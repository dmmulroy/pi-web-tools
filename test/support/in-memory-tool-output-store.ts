/** A `ToolOutputStore` that keeps saved files in memory, so tool tests can read them back. */
import { Context, Effect, Layer, Ref } from "effect";

import { type ToolOutputFile, ToolOutputStore } from "../../src/pi/tool-output-store.ts";

/** A file the code under test saved. */
export interface SavedToolOutput extends ToolOutputFile {
	/** Path the store reported for the file. */
	readonly path: string;
}

/** Service that exposes what the code under test saved. */
export class SavedToolOutputs extends Context.Service<
	SavedToolOutputs,
	{
		/** Every file saved so far, in order. */
		readonly all: Effect.Effect<ReadonlyArray<SavedToolOutput>>;
	}
>()("pi-web-tools/test/SavedToolOutputs") {}

/**
 * Layer that provides an in-memory `ToolOutputStore` and `SavedToolOutputs` to inspect it.
 *
 * **Details**
 *
 * Paths have the shape of the real store's: `/tmp/<prefix><n>/<fileName>`.
 */
export const inMemoryToolOutputStoreLayer: Layer.Layer<ToolOutputStore | SavedToolOutputs> = Layer.unwrap(
	Effect.gen(function* () {
		const saved = yield* Ref.make<ReadonlyArray<SavedToolOutput>>([]);
		return Layer.merge(
			Layer.succeed(
				ToolOutputStore,
				ToolOutputStore.of({
					saveText: (file) =>
						Ref.modify(saved, (files) => {
							const path = `/tmp/${file.directoryPrefix}${files.length + 1}/${file.fileName}`;
							return [path, [...files, { ...file, path }]];
						}),
				}),
			),
			Layer.succeed(SavedToolOutputs, { all: Ref.get(saved) }),
		);
	}),
);
