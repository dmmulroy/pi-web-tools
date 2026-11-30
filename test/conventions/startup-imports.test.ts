import { readFileSync } from "node:fs";
import { dirname, join, normalize } from "node:path";
import { assert, describe, it } from "@effect/vitest";

/**
 * Packages Pi must not load at startup. Registration loads only the Effect-free tool definitions;
 * `src/index.ts` imports `pi/web-tools-runtime.ts` (Effect, the services, and through them every
 * package below) on the first tool call. Loading Effect and the services eagerly added ~200ms to
 * every Pi launch, the HTML converters and `unpdf` more on top.
 */
const DEFERRED_PACKAGES = ["turndown", "turndown-plugin-gfm", "linkedom", "html-to-text", "unpdf"];

/** Effect and its packages, such as `effect/http` or `@effect/platform-node/NodeDns`. */
const isEffectPackage = (name: string): boolean =>
	name === "effect" || name.startsWith("effect/") || name.startsWith("@effect/");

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

	it("loading the extension entry point does not statically import Effect", () => {
		const { packages } = startupImportGraph("src/index.ts");

		assert.deepStrictEqual([...packages].filter(isEffectPackage), []);
	});

	it("the runtime loaded on first call reaches page-fetcher.ts and the deferred packages stay lazy there too", () => {
		const { files, packages } = startupImportGraph("src/pi/web-tools-runtime.ts");

		assert.isTrue(files.has(normalize("src/fetch/page-fetcher.ts")));
		assert.deepStrictEqual(
			DEFERRED_PACKAGES.filter((name) => packages.has(name)),
			[],
		);
	});
});
