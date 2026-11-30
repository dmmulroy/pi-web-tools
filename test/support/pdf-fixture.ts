/**
 * Builds a minimal valid PDF with one page per string, each drawing its text in Helvetica.
 *
 * The cross-reference table is computed, so PDF.js parses the file without recovery mode.
 *
 * @param pageTexts - Text of each page; an empty string makes a page with no text layer.
 */
export const buildPdf = (pageTexts: ReadonlyArray<string>): Uint8Array<ArrayBuffer> => {
	const fontObject = 3 + pageTexts.length * 2;
	const pageObject = (index: number): number => 3 + index * 2;
	const objects = [
		"<< /Type /Catalog /Pages 2 0 R >>",
		`<< /Type /Pages /Kids [${pageTexts.map((_, index) => `${pageObject(index)} 0 R`).join(" ")}] /Count ${pageTexts.length} >>`,
		...pageTexts.flatMap((text, index) => {
			const stream = `BT /F1 12 Tf 72 720 Td (${text}) Tj ET`;
			return [
				`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents ${pageObject(index) + 1} 0 R /Resources << /Font << /F1 ${fontObject} 0 R >> >> >>`,
				`<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
			];
		}),
		"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
	];
	let pdf = "%PDF-1.4\n";
	const offsets: Array<number> = [];
	objects.forEach((object, index) => {
		offsets.push(pdf.length);
		pdf += `${index + 1} 0 obj\n${object}\nendobj\n`;
	});
	const xrefOffset = pdf.length;
	pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
	pdf += offsets.map((offset) => `${String(offset).padStart(10, "0")} 00000 n \n`).join("");
	pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
	return Uint8Array.from(pdf, (character) => character.charCodeAt(0));
};
