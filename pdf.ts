import { err, ok, type Result } from "./result.ts";

export type PdfTextExtractionError =
	| { readonly _tag: "PdfExtractionFailed"; readonly cause: unknown }
	| { readonly _tag: "PdfHasNoText"; readonly pages: number };

export interface PdfTextExtractor {
	/** Extract plain text from an untrusted PDF, one entry per page. */
	extractText(pdf: Buffer): Promise<Result<readonly string[], PdfTextExtractionError>>;
}

const PDF_MAGIC = Buffer.from("%PDF-");
const PDF_MIME_TYPES = new Set(["application/pdf", "application/x-pdf"]);

/** Detect a PDF by its declared MIME type or, for generic binary responses, by its magic bytes. */
export function isPdfResponse(mime: string, body: Buffer): boolean {
	if (PDF_MIME_TYPES.has(mime)) return true;
	return body.subarray(0, PDF_MAGIC.length).equals(PDF_MAGIC);
}

/** Join extracted pages into one text document with page markers. */
export function formatPdfPages(pages: readonly string[]): string {
	if (pages.length === 1) return pages[0]?.trim() ?? "";
	return pages
		.map((page, index) => `--- Page ${index + 1} of ${pages.length} ---\n\n${page.trim()}`)
		.join("\n\n");
}

/** PDF text extraction backed by unpdf (a serverless build of PDF.js), loaded on first use. */
export class UnpdfTextExtractor implements PdfTextExtractor {
	async extractText(pdf: Buffer): Promise<Result<readonly string[], PdfTextExtractionError>> {
		try {
			const { extractText, getDocumentProxy } = await import("unpdf");
			const document = await getDocumentProxy(new Uint8Array(pdf));
			try {
				const { totalPages, text } = await extractText(document, { mergePages: false });
				if (text.every((page) => !page.trim())) {
					return err({ _tag: "PdfHasNoText", pages: totalPages });
				}
				return ok(text);
			} finally {
				await document.loadingTask.destroy().catch(() => undefined);
			}
		} catch (cause: unknown) {
			return err({ _tag: "PdfExtractionFailed", cause });
		}
	}
}
