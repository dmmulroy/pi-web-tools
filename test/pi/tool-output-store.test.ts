import { readFileSync, rmSync } from "node:fs";
import { basename, dirname } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import { Effect, FileSystem, Layer, Path, PlatformError } from "effect";

import {
	ToolOutputStore,
	toolOutputStoreLayer,
	toolOutputStoreLayerWithoutDependencies,
} from "../../src/pi/tool-output-store.ts";

const saveText = (content: string) =>
	Effect.flatMap(ToolOutputStore, (store) =>
		store.saveText({ directoryPrefix: "pi-web-tools-test-", fileName: "output.txt", content }),
	);

/** A file system whose disk is full: every temporary directory fails to be created. */
const fullDiskFileSystemLayer = Layer.merge(
	FileSystem.layerNoop({
		makeTempDirectory: () =>
			Effect.fail(
				PlatformError.systemError({
					_tag: "Unknown",
					module: "FileSystem",
					method: "makeTempDirectory",
					description: "ENOSPC: no space left on device",
				}),
			),
	}),
	Path.layer,
);

describe("ToolOutputStore", () => {
	it.live("writes the text to a new file in its own temporary directory", () =>
		Effect.gen(function* () {
			const first = yield* saveText("first — ünïcödé\n");
			const second = yield* saveText("second");
			yield* Effect.addFinalizer(() =>
				Effect.sync(() => {
					rmSync(dirname(first), { recursive: true, force: true });
					rmSync(dirname(second), { recursive: true, force: true });
				}),
			);

			assert.strictEqual(readFileSync(first, "utf8"), "first — ünïcödé\n");
			assert.strictEqual(readFileSync(second, "utf8"), "second");
			assert.strictEqual(basename(first), "output.txt");
			assert.match(basename(dirname(first)), /^pi-web-tools-test-/);
			assert.notStrictEqual(dirname(first), dirname(second));
		}).pipe(Effect.provide(toolOutputStoreLayer)),
	);

	it.effect("fails with ToolOutputStoreError, keeping the cause, when the file system refuses", () =>
		Effect.gen(function* () {
			const error = yield* Effect.flip(saveText("lost"));

			assert.strictEqual(error._tag, "ToolOutputStoreError");
			assert.strictEqual(error.reason, "TempFileWriteFailed");
			assert.include(String(error.cause), "ENOSPC");
			assert.notInclude(error.message, "ENOSPC");
		}).pipe(Effect.provide(toolOutputStoreLayerWithoutDependencies.pipe(Layer.provide(fullDiskFileSystemLayer)))),
	);
});
