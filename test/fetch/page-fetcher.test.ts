import { assert, describe, it } from "@effect/vitest";
import { Effect, Option, Result } from "effect";

import { acceptHeaderForFormat, PageFetcher } from "../../src/fetch/page-fetcher.ts";
import { WEB_FETCH_FORMATS, type WebFetchFormat } from "../../src/fetch/web-fetch-settings.ts";
import { parsePublicHttpUrl } from "../../src/http/public-http-url.ts";
import { FakeWeb, type FakeWebResponder } from "../support/fake-web.ts";
import { buildPdf } from "../support/pdf-fixture.ts";
import { pageFetcherTestLayer } from "../support/test-layers.ts";

const fetchPage = (format: WebFetchFormat, url = "https://example.com/page") =>
	Effect.flatMap(PageFetcher, (fetcher) => fetcher.fetch({ url: Result.getOrThrow(parsePublicHttpUrl(url)), format }));

const serving = (contentType: string | undefined, body: BodyInit): FakeWebResponder =>
	() => new Response(body, { status: 200, headers: contentType === undefined ? {} : { "content-type": contentType } });

const withWeb = (respond: FakeWebResponder) => Effect.provide(pageFetcherTestLayer(respond));

const ARTICLE_HTML = `
	<html>
		<head><title>Ignored title</title></head>
		<body><main><h1>Hello</h1><p>World, with a <a href="/docs">relative link</a>.</p></main></body>
	</html>
`;

describe("PageFetcher.fetch", () => {
	it.effect("returns plain text unchanged and asks for it with the format's Accept header", () =>
		Effect.gen(function* () {
			const page = yield* fetchPage("text");

			assert.strictEqual(page._tag === "Text" && page.text, "Plain text.");
			assert.strictEqual(page.mime, "text/plain");
			assert.strictEqual(page._tag === "Text" && page.decoder, "utf-8");
			assert.deepStrictEqual(page._tag === "Text" ? page.charset : Option.none(), Option.some("utf-8"));
			const [request] = yield* Effect.flatMap(FakeWeb, (web) => web.requests);
			assert.strictEqual(request?.headers["accept"], acceptHeaderForFormat("text"));
		}).pipe(withWeb(serving("text/plain; charset=utf-8", "Plain text."))),
	);

	it.effect("converts HTML to Markdown, resolving links against the final URL", () =>
		Effect.gen(function* () {
			const page = yield* fetchPage("markdown");

			const text = page._tag === "Text" ? page.text : "";
			assert.match(text, /# Hello/);
			assert.include(text, "[relative link](https://example.com/docs)");
			assert.notInclude(text, "Ignored title");
		}).pipe(withWeb(serving("text/html; charset=utf-8", ARTICLE_HTML))),
	);

	it.effect("converts HTML to plain text when text is requested", () =>
		Effect.gen(function* () {
			const page = yield* fetchPage("text");

			const text = page._tag === "Text" ? page.text : "";
			assert.include(text, "Hello");
			assert.notInclude(text, "<h1>");
			assert.notInclude(text, "# Hello");
		}).pipe(withWeb(serving("text/html", ARTICLE_HTML))),
	);

	it.effect("returns HTML source untouched when html is requested", () =>
		Effect.gen(function* () {
			const page = yield* fetchPage("html");

			assert.strictEqual(page._tag === "Text" && page.text, ARTICLE_HTML);
		}).pipe(withWeb(serving("text/html", ARTICLE_HTML))),
	);

	it.effect("falls back to plain text when Markdown conversion leaves a layout table as raw HTML", () =>
		Effect.gen(function* () {
			const page = yield* fetchPage("markdown");

			const text = page._tag === "Text" ? page.text : "";
			assert.include(text, "Cell one");
			assert.notMatch(text, /<t[dr]\b/);
		}).pipe(
			withWeb(
				serving(
					"text/html",
					`<html><body><main><table><tr><td><p>Cell one</p><ul><li>a</li></ul></td><td><div>Cell two</div></td></tr></table></main></body></html>`,
				),
			),
		),
	);

	it.effect("decodes text with the charset the response declares", () =>
		Effect.gen(function* () {
			const page = yield* fetchPage("text");

			assert.strictEqual(page._tag === "Text" && page.text, "café");
			assert.strictEqual(page._tag === "Text" && page.decoder, "iso-8859-1");
		}).pipe(withWeb(serving("text/plain; charset=ISO-8859-1", Uint8Array.of(0x63, 0x61, 0x66, 0xe9)))),
	);

	it.effect("returns raster images as bytes", () =>
		Effect.gen(function* () {
			const page = yield* fetchPage("markdown");

			assert.strictEqual(page._tag, "Image");
			assert.strictEqual(page.mime, "image/png");
			assert.strictEqual(page.bytes, 3);
			assert.deepStrictEqual(page._tag === "Image" ? [...page.data] : [], [1, 2, 3]);
		}).pipe(withWeb(serving("image/png", Uint8Array.of(1, 2, 3)))),
	);

	it.effect("extracts the text of a PDF, one marked section per page", () =>
		Effect.gen(function* () {
			const page = yield* fetchPage("markdown");

			assert.strictEqual(page.mime, "application/pdf");
			assert.strictEqual(page._tag === "Text" && page.decoder, "pdf");
			assert.strictEqual(
				page._tag === "Text" && page.text,
				"--- Page 1 of 2 ---\n\nFirst page\n\n--- Page 2 of 2 ---\n\nSecond page",
			);
		}).pipe(withWeb(serving("application/pdf", buildPdf(["First page", "Second page"])))),
	);

	it.effect("detects a PDF served as application/octet-stream by its leading bytes", () =>
		Effect.gen(function* () {
			const page = yield* fetchPage("text");

			assert.strictEqual(page.mime, "application/pdf");
			assert.strictEqual(page._tag === "Text" && page.text, "Only page");
		}).pipe(withWeb(serving("application/octet-stream", buildPdf(["Only page"])))),
	);

	it.effect("passes a PDF extraction failure through", () =>
		Effect.gen(function* () {
			const error = yield* Effect.flip(fetchPage("markdown"));

			assert.strictEqual(error._tag === "PdfTextExtractionError" && error.reason, "NoExtractableText");
		}).pipe(withWeb(serving("application/pdf", buildPdf([""])))),
	);

	it.effect("rejects binary content that is not a PDF, naming its media type", () =>
		Effect.gen(function* () {
			const error = yield* Effect.flip(fetchPage("markdown"));

			assert.strictEqual(error._tag === "PageContentError" && error.reason, "UnsupportedBinaryContent");
			assert.strictEqual(error.message, "Unsupported binary content (application/zip). Try a more text-oriented URL.");
		}).pipe(withWeb(serving("application/zip", Uint8Array.of(0x50, 0x4b, 3, 4)))),
	);

	it.effect("rejects a response without a Content-Type that is not a PDF", () =>
		Effect.gen(function* () {
			const error = yield* Effect.flip(fetchPage("markdown"));

			assert.strictEqual(error.message, "Unsupported binary content. Try a more text-oriented URL.");
		}).pipe(withWeb(serving(undefined, Uint8Array.of(0, 1, 2, 3)))),
	);

	it.effect("passes a request failure through", () =>
		Effect.gen(function* () {
			const error = yield* Effect.flip(fetchPage("markdown", "http://127.0.0.1/"));

			assert.strictEqual(error._tag, "PublicWebAddressBlockedError");
		}).pipe(withWeb(serving("text/plain", "unreachable"))),
	);
});

describe("acceptHeaderForFormat", () => {
	it("ranks the requested representation first and always accepts anything as a last resort", () => {
		assert.match(acceptHeaderForFormat("markdown"), /^text\/markdown;q=1\.0/);
		assert.match(acceptHeaderForFormat("text"), /^text\/plain;q=1\.0/);
		assert.match(acceptHeaderForFormat("html"), /^text\/html;q=1\.0/);
		for (const format of WEB_FETCH_FORMATS) assert.match(acceptHeaderForFormat(format), /\*\/\*;q=0\.1$/);
	});
});
