import { Context, Data, Effect, Layer, Option } from "effect";

/**
 * Classified reason a PDF produced no text.
 *
 * **Details**
 *
 * `ExtractionFailed` means the file could not be parsed, usually because it is corrupt or
 * encrypted. `NoExtractableText` means it parsed but every page is empty, as scanned images are.
 */
export type PdfTextExtractionFailureReason = "ExtractionFailed" | "NoExtractableText";

/** Typed failure raised when a PDF could not be turned into text. */
export class PdfTextExtractionError extends Data.TaggedError("PdfTextExtractionError")<{
	/** Operation that failed. */
	readonly operation: "extractPdfText";
	/** Classified reason no text was produced. */
	readonly reason: PdfTextExtractionFailureReason;
	/** Number of pages in the document; none when it could not be parsed. */
	readonly pages: Option.Option<number>;
	/** Searchable description of the failure, ending with what to do next; safe to show the model. */
	readonly message: string;
	/** Underlying parser error; none when the document parsed. */
	readonly cause: Option.Option<unknown>;
}> {}

const PDF_MAGIC = new TextEncoder().encode("%PDF-");
const PDF_MIME_TYPES = new Set(["application/pdf", "application/x-pdf"]);

/**
 * Detects a PDF by its declared media type or by its leading `%PDF-` bytes.
 *
 * **Details**
 *
 * The byte check catches PDFs served as `application/octet-stream`.
 *
 * @param mime - Lower-cased media type of the response; empty when it declared none.
 * @param body - The response body.
 */
export const isPdfResponse = (mime: string, body: Uint8Array): boolean =>
	PDF_MIME_TYPES.has(mime) || PDF_MAGIC.every((byte, index) => body[index] === byte);

/**
 * Joins extracted pages into one document, marking where each page starts.
 *
 * @param pages - Text of each page, in order.
 * @returns The trimmed page text alone for a single page; otherwise every page under a
 *   `--- Page N of M ---` marker.
 */
export const formatPdfPages = (pages: ReadonlyArray<string>): string => {
	const [onlyPage] = pages;
	if (pages.length === 1 && onlyPage !== undefined) return onlyPage.trim();
	return pages.map((page, index) => `--- Page ${index + 1} of ${pages.length} ---\n\n${page.trim()}`).join("\n\n");
};

/** Service interface of {@link PdfTextExtractor}. */
export interface IPdfTextExtractor {
	/**
	 * Extracts the text of an untrusted PDF.
	 *
	 * @returns One string per page, or fails with `PdfTextExtractionError` when the file cannot be
	 *   parsed or holds no text.
	 */
	readonly extractText: (pdf: Uint8Array) => Effect.Effect<ReadonlyArray<string>, PdfTextExtractionError>;
}

/** Service that extracts text from PDF documents. */
export class PdfTextExtractor extends Context.Service<PdfTextExtractor, IPdfTextExtractor>()(
	"pi-web-tools/PdfTextExtractor",
) {}

const extractionFailed = (cause: unknown): PdfTextExtractionError =>
	new PdfTextExtractionError({
		operation: "extractPdfText",
		reason: "ExtractionFailed",
		pages: Option.none(),
		message: "PDF text extraction failed; the file may be corrupt or encrypted. Use another source for this document.",
		cause: Option.some(cause),
	});

/**
 * Constructs the PDF text extractor backed by unpdf, a serverless build of PDF.js.
 *
 * **Details**
 *
 * The library is imported on first use and reused afterwards, so sessions that never fetch a
 * PDF do not pay for loading it. Each document is destroyed when extraction ends, including on
 * interruption.
 *
 * @returns The extractor; constructing it never fails.
 */
export const makePdfTextExtractor = Effect.gen(function* () {
	const loadUnpdf = yield* Effect.cached(
		Effect.tryPromise({ try: () => import("unpdf"), catch: extractionFailed }).pipe(
			Effect.withSpan("PdfTextExtractor.loadLibrary"),
		),
	);

	return PdfTextExtractor.of({
		extractText: Effect.fn("PdfTextExtractor.extractText")(function* (pdf: Uint8Array) {
			const unpdf = yield* loadUnpdf;
			const document = yield* Effect.acquireRelease(
				// PDF.js takes ownership of the buffer it is given, so it gets its own copy.
				Effect.tryPromise({ try: () => unpdf.getDocumentProxy(new Uint8Array(pdf)), catch: extractionFailed }),
				(loaded) => Effect.tryPromise(() => loaded.loadingTask.destroy()).pipe(Effect.ignore),
			);
			const { totalPages, text } = yield* Effect.tryPromise({
				try: () => unpdf.extractText(document, { mergePages: false }),
				catch: extractionFailed,
			});
			yield* Effect.annotateCurrentSpan({ "pdf.pages": totalPages });
			if (text.every((page) => page.trim() === "")) {
				return yield* new PdfTextExtractionError({
					operation: "extractPdfText",
					reason: "NoExtractableText",
					pages: Option.some(totalPages),
					message: `PDF has no extractable text (${totalPages} page${totalPages === 1 ? "" : "s"}); it is likely scanned images. Use another source for this document.`,
					cause: Option.none(),
				});
			}
			return text;
		}, Effect.scoped),
	});
});

/** Layer that provides the unpdf-backed PDF text extractor; it has no dependencies to select. */
export const pdfTextExtractorLayerWithoutDependencies = Layer.effect(PdfTextExtractor, makePdfTextExtractor);

/** Layer that provides the unpdf-backed PDF text extractor. */
export const pdfTextExtractorLayer = pdfTextExtractorLayerWithoutDependencies;
