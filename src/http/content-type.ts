import { Option } from "effect";

/** How a response body is handled, decided from its media type alone. */
export type ContentKind = "html" | "text" | "raster-image" | "svg" | "binary";

/** A `Content-Type` header split into the parts the tools act on. */
export interface ParsedContentType {
	/** The header as received, trimmed; empty when the response had none. */
	readonly contentType: string;
	/** Lower-cased media type without parameters, such as `text/html`; empty when absent. */
	readonly mime: string;
	/** Lower-cased `charset` parameter; none when the header names no charset. */
	readonly charset: Option.Option<string>;
	/** How the body is handled. */
	readonly kind: ContentKind;
}

const HTML_MIME_TYPES = new Set(["text/html", "application/xhtml+xml"]);
const TEXT_MIME_TYPES = new Set([
	"application/json",
	"application/ld+json",
	"application/xml",
	"application/rss+xml",
	"application/atom+xml",
	"application/javascript",
	"application/x-javascript",
	"application/ecmascript",
]);
const RASTER_IMAGE_MIME_TYPES = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"]);

/**
 * Classifies a media type by how its body is handled.
 *
 * **Details**
 *
 * `text/*`, JSON, XML, and JavaScript types are text; any `+xml` or `+json` suffix is text; PNG,
 * JPEG, GIF, and WebP are raster images. An empty or unrecognized type is binary.
 *
 * @param mime - Media type without parameters; case and surrounding whitespace are ignored.
 */
export const classifyMimeType = (mime: string): ContentKind => {
	const normalized = mime.trim().toLowerCase();
	if (normalized === "") return "binary";
	if (HTML_MIME_TYPES.has(normalized)) return "html";
	if (RASTER_IMAGE_MIME_TYPES.has(normalized)) return "raster-image";
	if (normalized === "image/svg+xml") return "svg";
	if (normalized.startsWith("text/")) return "text";
	if (TEXT_MIME_TYPES.has(normalized) || normalized.endsWith("+xml") || normalized.endsWith("+json")) return "text";
	return "binary";
};

/**
 * Parses a `Content-Type` header value.
 *
 * @param header - The header value; none when the response had no `Content-Type`.
 * @returns The media type, charset, and content kind; a missing header is binary with empty text.
 */
export const parseContentType = (header: Option.Option<string>): ParsedContentType => {
	const contentType = Option.getOrElse(header, () => "").trim();
	const mime = (contentType.split(";")[0] ?? "").trim().toLowerCase();
	const charset = Option.fromNullishOr(/charset\s*=\s*['"]?([^;'"]+)/i.exec(contentType)?.[1]).pipe(
		Option.map((value) => value.trim().toLowerCase()),
		Option.filter((value) => value !== ""),
	);
	return { contentType, mime, charset, kind: classifyMimeType(mime) };
};

/** Text decoded from response bytes, with the decoder that produced it. */
export interface DecodedText {
	/** The decoded text; undecodable bytes become U+FFFD. */
	readonly text: string;
	/** WHATWG encoding label that was used, such as `utf-8` or `iso-8859-1`. */
	readonly decoder: string;
}

const normalizeCharsetLabel = (charset: string): string => (charset === "utf8" ? "utf-8" : charset);

const isSupportedEncoding = (label: string): boolean => {
	try {
		new TextDecoder(label);
		return true;
	} catch {
		// `TextDecoder` throws a RangeError for a label it does not know; there is no query API.
		return false;
	}
};

/**
 * Decodes response bytes as text using the declared charset, falling back to UTF-8.
 *
 * @param bytes - The complete response body.
 * @param charset - Charset from the `Content-Type` header; none, or a label the platform does not
 *   know, decodes as UTF-8.
 */
export const decodeTextBytes = (bytes: Uint8Array, charset: Option.Option<string>): DecodedText => {
	const decoder = Option.map(charset, normalizeCharsetLabel).pipe(
		Option.filter(isSupportedEncoding),
		Option.getOrElse(() => "utf-8"),
	);
	return { text: new TextDecoder(decoder).decode(bytes), decoder };
};
