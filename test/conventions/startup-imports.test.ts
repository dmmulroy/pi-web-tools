import { readFileSync } from "node:fs";
import { dirname, join, normalize } from "node:path";
import { assert, describe, it } from "@effect/vitest";

/**
 * Packages Pi must not load at startup. Each is imported on first use instead (`unpdf` in
 * `pdf-text-extractor.ts`, the HTML converters through `./html.ts` in `page-fetcher.ts`), because
 * loading them eagerly adds ~100ms to every Pi launch.
 */
const DEFERRED_PACKAGES = ["turndown", "turndown-plugin-gfm", "linkedom", "html-to-text", "unpdf"];

/** Static `import ... from` / `export ... from` specifiers; `import type` is erased and skipped. */
const staticImports = (path: string): Array<string> =>
	[...readFileSync(path, "utf8").matchAll(/^(?:import|export)(?!\s+type\b)[^;]*?\sfrom\s+"([^"]+)"/gm)].flatMap(
		(match) => (match[1] === undefined ? [] : [match[1]]),
	);

/** Walks relative static imports from an entry point; returns every file and package it reaches. */
const startupImportGraph = (entry: string): { files: Set<string>; packages: Set<string> } => {
	const files = new Set<string>();
	const packages = new Set<string>();
	const visit = (path: string): void => {
		if (files.has(path)) return;
		files.add(path);
		for (const specifier of staticImports(path)) {
			if (specifier.startsWith(".")) visit(normalize(join(dirname(path), specifier)));
			else packages.add(specifier);
		}
	};
	visit(entry);
	return { files, packages };
};

describe("startup imports", () => {
	it("loading the extension entry point does not statically import the deferred packages", () => {
		const { packages } = startupImportGraph("src/index.ts");

		assert.deepStrictEqual(
			DEFERRED_PACKAGES.filter((name) => packages.has(name)),
			[],
		);
	});

	it("the startup import graph reaches page-fetcher.ts, so the check above covers webfetch", () => {
		const { files } = startupImportGraph("src/index.ts");

		assert.isTrue(files.has(normalize("src/fetch/page-fetcher.ts")));
	});
});
