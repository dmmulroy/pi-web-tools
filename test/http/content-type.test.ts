import { assert, describe, it } from "@effect/vitest";
import { Option, Schema } from "effect";

import { classifyMimeType, decodeTextBytes, parseContentType } from "../../src/http/content-type.ts";

describe("parseContentType", () => {
	it("normalizes case and splits the media type from its charset", () => {
		const parsed = parseContentType(Option.some("TEXT/HTML; charset=UTF-8"));
		assert.strictEqual(parsed.kind, "html");
		assert.strictEqual(parsed.mime, "text/html");
		assert.deepStrictEqual(parsed.charset, Option.some("utf-8"));
		assert.strictEqual(parsed.contentType, "TEXT/HTML; charset=UTF-8");
	});

	it("reads quoted charsets and ignores other parameters", () => {
		assert.deepStrictEqual(
			parseContentType(Option.some('text/plain; boundary=x; charset="ISO-8859-1"')).charset,
			Option.some("iso-8859-1"),
		);
		assert.deepStrictEqual(parseContentType(Option.some("text/plain; boundary=x")).charset, Option.none());
	});

	it("treats a missing header as binary content of unknown type", () => {
		assert.deepStrictEqual(parseContentType(Option.none()), {
			contentType: "",
			mime: "",
			charset: Option.none(),
			kind: "binary",
		});
	});
});

describe("classifyMimeType", () => {
	it("recognizes HTML, text, images, SVG, and falls back to binary", () => {
		assert.strictEqual(classifyMimeType("application/xhtml+xml"), "html");
		assert.strictEqual(classifyMimeType("image/svg+xml"), "svg");
		assert.strictEqual(classifyMimeType("image/png"), "raster-image");
		assert.strictEqual(classifyMimeType("image/webp"), "raster-image");
		assert.strictEqual(classifyMimeType("application/json"), "text");
		assert.strictEqual(classifyMimeType("application/vnd.api+json"), "text");
		assert.strictEqual(classifyMimeType("application/rss+xml"), "text");
		assert.strictEqual(classifyMimeType("text/markdown"), "text");
		assert.strictEqual(classifyMimeType("application/octet-stream"), "binary");
		assert.strictEqual(classifyMimeType("image/tiff"), "binary");
		assert.strictEqual(classifyMimeType(""), "binary");
	});

	it.prop(
		"ignores case and surrounding whitespace",
		[Schema.Literals(["text/html", "image/png", "application/json", "application/pdf", "image/svg+xml", "text/csv"])],
		([mime]) => {
			assert.strictEqual(classifyMimeType(`  ${mime.toUpperCase()} `), classifyMimeType(mime));
		},
	);
});

describe("decodeTextBytes", () => {
	it("decodes with the declared charset", () => {
		// 0xE9 is "é" in ISO-8859-1 and an invalid sequence in UTF-8.
		assert.deepStrictEqual(decodeTextBytes(Uint8Array.of(0x63, 0x61, 0x66, 0xe9), Option.some("iso-8859-1")), {
			text: "café",
			decoder: "iso-8859-1",
		});
	});

	it("falls back to UTF-8 for a missing or unknown charset", () => {
		const bytes = new TextEncoder().encode("naïve");
		assert.deepStrictEqual(decodeTextBytes(bytes, Option.none()), { text: "naïve", decoder: "utf-8" });
		assert.deepStrictEqual(decodeTextBytes(bytes, Option.some("not-a-charset")), { text: "naïve", decoder: "utf-8" });
		assert.deepStrictEqual(decodeTextBytes(bytes, Option.some("utf8")), { text: "naïve", decoder: "utf-8" });
	});

	it.prop("round-trips any text through UTF-8", [Schema.String], ([text]) => {
		// Lone surrogates cannot be encoded; the encoder replaces them, as it does in production.
		const wellFormed = text.toWellFormed();
		assert.strictEqual(decodeTextBytes(new TextEncoder().encode(wellFormed), Option.none()).text, wellFormed);
	});
});
