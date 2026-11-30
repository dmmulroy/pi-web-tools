import * as NodeFileSystem from "@effect/platform-node/NodeFileSystem";
import * as NodePath from "@effect/platform-node/NodePath";
import { Context, Data, Effect, FileSystem, Layer, Path } from "effect";

/** Typed failure raised when tool output could not be saved to a temporary file. */
export class ToolOutputStoreError extends Data.TaggedError("ToolOutputStoreError")<{
	/** Operation that failed. */
	readonly operation: "saveToolOutput";
	/** Classified reason: the temporary directory or the file could not be written. */
	readonly reason: "TempFileWriteFailed";
	/** Searchable description of the failure, ending with what to do next; safe to show the model. */
	readonly message: string;
	/** Underlying file system error. */
	readonly cause: unknown;
}> {}

/** A text file to keep after the tool call that produced it has returned. */
export interface ToolOutputFile {
	/** Prefix of the fresh temporary directory, such as `pi-webfetch-`. */
	readonly directoryPrefix: string;
	/** File name inside that directory, such as `output.txt`. */
	readonly fileName: string;
	/** The complete text to write, as UTF-8. */
	readonly content: string;
}

/** Service interface of {@link ToolOutputStore}. */
export interface IToolOutputStore {
	/**
	 * Writes text to a new file the model can read later with its file tools.
	 *
	 * **Details**
	 *
	 * Each call creates its own directory under the system temporary directory. The file is
	 * left in place on purpose: the model is told its path and may read it in a later turn.
	 *
	 * @returns The absolute path of the written file, or fails with `ToolOutputStoreError`.
	 */
	readonly saveText: (file: ToolOutputFile) => Effect.Effect<string, ToolOutputStoreError>;
}

/** Service that saves tool output too large or too raw to return to the model inline. */
export class ToolOutputStore extends Context.Service<ToolOutputStore, IToolOutputStore>()(
	"pi-web-tools/ToolOutputStore",
) {}

/**
 * Constructs the output store over the contextual file system.
 *
 * @returns The store; constructing it never fails.
 */
export const makeToolOutputStore = Effect.gen(function* () {
	const fileSystem = yield* FileSystem.FileSystem;
	const path = yield* Path.Path;

	return ToolOutputStore.of({
		saveText: Effect.fn("ToolOutputStore.saveText")(
			function* (file: ToolOutputFile) {
				const directory = yield* fileSystem.makeTempDirectory({ prefix: file.directoryPrefix });
				const outputPath = path.join(directory, file.fileName);
				yield* fileSystem.writeFileString(outputPath, file.content);
				yield* Effect.annotateCurrentSpan({ "file.size": file.content.length });
				return outputPath;
			},
			Effect.catchTag("PlatformError", (cause) =>
				Effect.fail(
					new ToolOutputStoreError({
						operation: "saveToolOutput",
						reason: "TempFileWriteFailed",
						message:
							"Failed to save the full tool output to a temporary file. Check that the system temporary directory is writable, then call the tool again.",
						cause,
					}),
				),
			),
		),
	});
});

/** Layer that provides the output store without selecting a file system. */
export const toolOutputStoreLayerWithoutDependencies = Layer.effect(ToolOutputStore, makeToolOutputStore);

/** Layer that provides the output store over the Node.js file system. */
export const toolOutputStoreLayer = toolOutputStoreLayerWithoutDependencies.pipe(
	Layer.provide([NodeFileSystem.layer, NodePath.layer]),
);
