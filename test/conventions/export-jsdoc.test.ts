import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { assert, describe, it } from "@effect/vitest";

/** Lists every `.ts` file under a directory, recursively. */
const typeScriptFiles = (directory: string): Array<string> =>
	readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
		const path = join(directory, entry.name);
		if (entry.isDirectory()) return typeScriptFiles(path);
		return entry.name.endsWith(".ts") ? [path] : [];
	});

/** Finds `export` declarations that are not directly preceded by a JSDoc comment. */
const undocumentedExports = (path: string): Array<string> => {
	const lines = readFileSync(path, "utf8").split("\n");
	return lines.flatMap((line, index) => {
		if (!/^export (default |declare )?(async )?(const|function|class|interface|type|enum)\b/.test(line)) return [];
		const previous = (lines[index - 1] ?? "").trim();
		return previous.endsWith("*/") ? [] : [`${path}:${index + 1}: ${line.trim()}`];
	});
};

describe("source conventions", () => {
	it("every exported declaration in src/ and tools/ has a JSDoc comment directly above it", () => {
		const undocumented = [...typeScriptFiles("src"), ...typeScriptFiles("tools")].flatMap(undocumentedExports);

		assert.deepStrictEqual(undocumented, []);
	});
});
