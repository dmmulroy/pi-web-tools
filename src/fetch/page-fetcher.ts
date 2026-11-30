import { Context, Data, Effect, Layer, Option } from "effect";
import { Headers } from "effect/http";

import { decodeTextBytes, parseContentType } from "../http/content-type.ts";
import type { PublicHttpUrl } from "../http/public-http-url.ts";
import {
	formatPdfPages,
	isPdfResponse,
	type PdfTextExtractionError,
	PdfTextExtractor,
	pdfTextExtractorLayer,
} from "./pdf-text-extractor.ts";
import { PublicWebClient, type PublicWebClientError, publicWebClientLayer } from "./public-web-client.ts";
import type { WebFetchFormat } from "./web-fetch-settings.ts";

/** What to fetch and which representation to return it in. */
export interface PageFetchRequest {
	/** Page, document, or image to fetch. */
	readonly url: PublicHttpUrl;
	/** Representation wanted for HTML pages; other text is returned as served. */
	readonly format: WebFetchFormat;
}

/** Facts about the response that every fetched resource carries. */
interface FetchedResource {
	/** URL the caller asked for. */
	readonly requestedUrl: PublicHttpUrl;
	/** URL that answered, after redirects. */
	readonly finalUrl: PublicHttpUrl;
	/** Format the caller asked for. */
	readonly format: WebFetchFormat;
	/** HTTP status of the response. */
	readonly status: number;
	/** Media type that was acted on, such as `text/html` or `application/pdf`. */
	readonly mime: string;
	/** `Content-Type` header as received; empty when the response had none. */
	readonly contentType: string;
	/** Size of the response body in bytes. */
	readonly bytes: number;
}

/** A page, text file, or PDF, converted to text. */
export interface FetchedText extends FetchedResource {
	readonly _tag: "Text";
	/** Charset the response declared; none when it declared none or the resource is a PDF. */
	readonly charset: Option.Option<string>;
	/** How the bytes became text: an encoding label such as `utf-8`, or `pdf`. */
	readonly decoder: string;
	/** The converted text. */
	readonly text: string;
}

/** A PNG, JPEG, GIF, or WebP image, returned as served. */
export interface FetchedImage extends FetchedResource {
	readonly _tag: "Image";
	/** The image bytes. */
	readonly data: Uint8Array;
}

/** Result of fetching one public web resource. */
export type FetchedPage = FetchedText | FetchedImage;

/**
 * Classified reason a fetched response could not be turned into text or an image.
 *
 * **Details**
 *
 * `UnsupportedBinaryContent` means the response is neither text, a supported image, nor a PDF.
 * `HtmlConversionFailed` means the HTML could not be converted to the requested format.
 */
export type PageContentFailureReason = "UnsupportedBinaryContent" | "HtmlConversionFailed";

/** Typed failure raised when a fetched response has content `webfetch` cannot return. */
export class PageContentError extends Data.TaggedError("PageContentError")<{
	/** Operation that failed. */
	readonly operation: "fetchPage";
	/** Classified reason the content could not be returned. */
	readonly reason: PageContentFailureReason;
	/** Media type of the response; none when it declared none. */
	readonly mime: Option.Option<string>;
	/** Searchable description of the failure, ending with what to do next; safe to show the model. */
	readonly message: string;
	/** Underlying converter error; none for unsupported content. */
	readonly cause: Option.Option<unknown>;
}> {}

/** Every failure fetching a page can produce. */
export type PageFetchError = PublicWebClientError | PageContentError | PdfTextExtractionError;

/**
 * Returns the `Accept` header that ranks representations for a `webfetch` format.
 *
 * **Details**
 *
 * Markdown is preferred for `markdown` because some sites serve it directly, which is more
 * faithful than converting their HTML.
 */
export const acceptHeaderForFormat = (format: WebFetchFormat): string => {
	switch (format) {
		case "markdown":
			return "text/markdown;q=1.0, text/x-markdown;q=0.9, text/plain;q=0.8, text/html;q=0.7, application/xhtml+xml;q=0.6, */*;q=0.1";
		case "text":
			return "text/plain;q=1.0, text/markdown;q=0.9, text/html;q=0.8, application/xhtml+xml;q=0.7, */*;q=0.1";
		case "html":
			return "text/html;q=1.0, application/xhtml+xml;q=0.9, text/plain;q=0.8, text/markdown;q=0.7, */*;q=0.1";
	}
};

/**
 * Converts served text to the requested format; only HTML is ever rewritten.
 *
 * **Details**
 *
 * The HTML converters (`./html.ts`: linkedom, Turndown, html-to-text) are imported on the first
 * conversion, not at load: loading them eagerly added ~100ms to Pi's startup.
 */
const convertText = (text: string, kind: "html" | "text" | "svg", format: WebFetchFormat, baseUrl: PublicHttpUrl) =>
	Effect.tryPromise({
		try: async () => {
			if (kind !== "html" || format === "html") return text;
			const { htmlToMarkdown, htmlToText, isPoorMarkdownConversion } = await import("./html.ts");
			if (format === "text") return htmlToText(text, baseUrl);
			const markdown = htmlToMarkdown(text, baseUrl);
			// Table-heavy layouts convert to Markdown full of raw HTML; plain text reads better.
			return isPoorMarkdownConversion(markdown) ? htmlToText(text, baseUrl) : markdown;
		},
		catch: (cause) =>
			new PageContentError({
				operation: "fetchPage",
				reason: "HtmlConversionFailed",
				mime: Option.some("text/html"),
				message: `HTML conversion to ${format} failed. Retry with format "html" to get the page source.`,
				cause: Option.some(cause),
			}),
	}).pipe(Effect.withSpan("PageFetcher.convertText", { attributes: { "content.kind": kind, format } }));

/** Service interface of {@link PageFetcher}. */
export interface IPageFetcher {
	/**
	 * Fetches a public web resource and converts it to the requested representation.
	 *
	 * **Details**
	 *
	 * HTML becomes Markdown or plain text unless `html` is requested. Other text is returned as
	 * served. PDFs, including those served as `application/octet-stream`, become text with one
	 * marked section per page. Raster images are returned as bytes.
	 *
	 * @returns The fetched text or image, or fails with a `PublicWebClientError` when the
	 *   request fails, `PdfTextExtractionError` when a PDF yields no text, or `PageContentError`
	 *   when the content is unsupported or cannot be converted.
	 */
	readonly fetch: (request: PageFetchRequest) => Effect.Effect<FetchedPage, PageFetchError>;
}

/** Service that fetches a web page, document, or image and makes it readable for a model. */
export class PageFetcher extends Context.Service<PageFetcher, IPageFetcher>()("pi-web-tools/PageFetcher") {}

/**
 * Constructs the page fetcher over the contextual web client and PDF extractor.
 *
 * @returns The fetcher; constructing it never fails.
 */
export const makePageFetcher = Effect.gen(function* () {
	const publicWeb = yield* PublicWebClient;
	const pdf = yield* PdfTextExtractor;

	return PageFetcher.of({
		fetch: Effect.fn("PageFetcher.fetch")(function* (request: PageFetchRequest) {
			const response = yield* publicWeb.get({ url: request.url, accept: acceptHeaderForFormat(request.format) });
			const contentType = parseContentType(Headers.get(response.headers, "content-type"));
			const resource = {
				requestedUrl: response.requestedUrl,
				finalUrl: response.finalUrl,
				format: request.format,
				status: response.status,
				contentType: contentType.contentType,
				bytes: response.body.byteLength,
			};
			yield* Effect.annotateCurrentSpan({ "content.kind": contentType.kind, "content.mime": contentType.mime });

			switch (contentType.kind) {
				case "raster-image":
					return { ...resource, _tag: "Image", mime: contentType.mime, data: response.body } satisfies FetchedImage;
				case "binary": {
					if (!isPdfResponse(contentType.mime, response.body)) {
						const mime = Option.liftPredicate(contentType.mime, (value) => value !== "");
						return yield* new PageContentError({
							operation: "fetchPage",
							reason: "UnsupportedBinaryContent",
							mime,
							message: `Unsupported binary content${Option.match(mime, {
								onNone: () => "",
								onSome: (value) => ` (${value})`,
							})}. Try a more text-oriented URL.`,
							cause: Option.none(),
						});
					}
					const pages = yield* pdf.extractText(response.body);
					return {
						...resource,
						_tag: "Text",
						mime: "application/pdf",
						charset: Option.none(),
						decoder: "pdf",
						text: formatPdfPages(pages),
					} satisfies FetchedText;
				}
				case "html":
				case "text":
				case "svg": {
					const decoded = decodeTextBytes(response.body, contentType.charset);
					const text = yield* convertText(decoded.text, contentType.kind, request.format, response.finalUrl);
					return {
						...resource,
						_tag: "Text",
						mime: contentType.mime,
						charset: contentType.charset,
						decoder: decoded.decoder,
						text,
					} satisfies FetchedText;
				}
			}
		}),
	});
});

/** Layer that provides the page fetcher without selecting a web client or PDF extractor. */
export const pageFetcherLayerWithoutDependencies = Layer.effect(PageFetcher, makePageFetcher);

/** Layer that provides the page fetcher over the public web and the unpdf extractor. */
export const pageFetcherLayer = pageFetcherLayerWithoutDependencies.pipe(
	Layer.provide([publicWebClientLayer, pdfTextExtractorLayer]),
);
