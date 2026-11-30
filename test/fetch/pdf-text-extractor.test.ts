import { assert, describe, it, layer } from "@effect/vitest";
import { Arbitrary, Effect, Option } from "effect";

import {
	formatPdfPages,
	isPdfResponse,
	PdfTextExtractor,
	pdfTextExtractorLayer,
} from "../../src/fetch/pdf-text-extractor.ts";
import { SingleLineText } from "../support/arbitraries.ts";
import { buildPdf } from "../support/pdf-fixture.ts";

const extractText = (pdf: Uint8Array) => Effect.flatMap(PdfTextExtractor, (extractor) => extractor.extractText(pdf));

layer(pdfTextExtractorLayer)("PdfTextExtractor", (it) => {
	it.effect("extracts the text of each page of a real PDF", () =>
		Effect.gen(function* () {
			const pages = yield* extractText(buildPdf(["Hello from a PDF", "Second page"]));

			assert.deepStrictEqual(
				pages.map((page) => page.trim()),
				["Hello from a PDF", "Second page"],
			);
		}),
	);

	it.effect("leaves the caller's bytes usable after extraction", () =>
		Effect.gen(function* () {
			const pdf = buildPdf(["Reusable"]);
			const before = pdf.byteLength;

			yield* extractText(pdf);
			const again = yield* extractText(pdf);

			assert.strictEqual(pdf.byteLength, before);
			assert.deepStrictEqual(
				again.map((page) => page.trim()),
				["Reusable"],
			);
		}),
	);

	it.effect("reports a PDF without a text layer, with its page count", () =>
		Effect.gen(function* () {
			const error = yield* Effect.flip(extractText(buildPdf(["", ""])));

			assert.strictEqual(error.reason, "NoExtractableText");
			assert.deepStrictEqual(error.pages, Option.some(2));
			assert.include(error.message, "2 pages");
		}),
	);

	it.effect("fails with ExtractionFailed for a corrupt PDF instead of dying", () =>
		Effect.gen(function* () {
			const error = yield* Effect.flip(extractText(new TextEncoder().encode("%PDF-1.4 garbage")));

			assert.strictEqual(error.reason, "ExtractionFailed");
			assert.deepStrictEqual(error.pages, Option.none());
		}),
	);
});

describe("isPdfResponse", () => {
	it("accepts a PDF media type or the %PDF- magic bytes", () => {
		assert.isTrue(isPdfResponse("application/pdf", new Uint8Array()));
		assert.isTrue(isPdfResponse("application/x-pdf", new Uint8Array()));
		assert.isTrue(isPdfResponse("application/octet-stream", new TextEncoder().encode("%PDF-1.7")));
		assert.isFalse(isPdfResponse("application/octet-stream", new TextEncoder().encode("PK\u0003\u0004")));
		assert.isFalse(isPdfResponse("application/octet-stream", new TextEncoder().encode("%PD")));
		assert.isFalse(isPdfResponse("", new Uint8Array()));
	});
});

describe("formatPdfPages", () => {
	it("leaves a single page unmarked and trimmed", () => {
		assert.strictEqual(formatPdfPages(["  only  "]), "only");
	});

	it("marks each page of a longer document", () => {
		assert.strictEqual(
			formatPdfPages(["First page", "Second page"]),
			"--- Page 1 of 2 ---\n\nFirst page\n\n--- Page 2 of 2 ---\n\nSecond page",
		);
	});

	it.prop(
		"keeps every page's text, in order, under a numbered marker",
		[Arbitrary.array(Arbitrary.schema(SingleLineText), { minLength: 2, maxLength: 6 })],
		([pages]) => {
			const formatted = formatPdfPages(pages);
			const sections = formatted.split(/--- Page \d+ of \d+ ---\n\n/).slice(1);
			assert.deepStrictEqual(
				sections.map((section) => section.trim()),
				pages,
			);
			assert.lengthOf(formatted.match(new RegExp(`of ${pages.length} ---`, "g")) ?? [], pages.length);
		},
	);

	it("formats an empty document as empty text", () => {
		assert.strictEqual(formatPdfPages([]), "");
	});
});
