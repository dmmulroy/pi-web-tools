import test from "node:test";
import assert from "node:assert/strict";
import { formatPdfPages, isPdfResponse, UnpdfTextExtractor } from "../pdf.ts";

/** Build a minimal valid one-page PDF that draws `text`, with a correct xref table. */
function buildPdf(text: string): Buffer {
	const stream = `BT /F1 12 Tf 72 720 Td (${text}) Tj ET`;
	const objects = [
		"<< /Type /Catalog /Pages 2 0 R >>",
		"<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
		"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
		`<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
		"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
	];
	let pdf = "%PDF-1.4\n";
	const offsets: number[] = [];
	objects.forEach((object, index) => {
		offsets.push(pdf.length);
		pdf += `${index + 1} 0 obj\n${object}\nendobj\n`;
	});
	const xrefOffset = pdf.length;
	pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
	pdf += offsets.map((offset) => `${String(offset).padStart(10, "0")} 00000 n \n`).join("");
	pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
	return Buffer.from(pdf, "latin1");
}

test("UnpdfTextExtractor extracts text from a real PDF", async () => {
	const result = await new UnpdfTextExtractor().extractText(buildPdf("Hello from a PDF"));

	assert.equal(result._tag, "ok");
	assert.deepEqual(result.value.map((page) => page.trim()), ["Hello from a PDF"]);
});

test("UnpdfTextExtractor reports PDFs without a text layer", async () => {
	const result = await new UnpdfTextExtractor().extractText(buildPdf(""));

	assert.deepEqual(result, { _tag: "err", error: { _tag: "PdfHasNoText", pages: 1 } });
});

test("UnpdfTextExtractor returns an error for corrupt PDFs instead of throwing", async () => {
	const result = await new UnpdfTextExtractor().extractText(Buffer.from("%PDF-1.4 garbage"));

	assert.equal(result._tag === "err" && result.error._tag, "PdfExtractionFailed");
});

test("isPdfResponse uses the MIME type or magic bytes", () => {
	assert.equal(isPdfResponse("application/pdf", Buffer.alloc(0)), true);
	assert.equal(isPdfResponse("application/octet-stream", Buffer.from("%PDF-1.7")), true);
	assert.equal(isPdfResponse("application/octet-stream", Buffer.from("PK\u0003\u0004")), false);
});

test("formatPdfPages leaves single pages unmarked", () => {
	assert.equal(formatPdfPages(["  only  "]), "only");
});
