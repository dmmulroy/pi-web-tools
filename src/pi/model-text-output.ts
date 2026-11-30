import { DEFAULT_MAX_BYTES, DEFAULT_MAX_LINES, formatSize, truncateHead } from "@earendil-works/pi-coding-agent";
import { Effect, Option } from "effect";

import { ToolOutputStore, type ToolOutputStoreError } from "./tool-output-store.ts";

/** Tool text sized for a model's context, with the full text saved when it had to be cut. */
export interface ModelTextOutput {
	/** Text to return to the model; ends with a truncation notice when it was cut. */
	readonly text: string;
	/** Whether the text was cut to fit Pi's tool output limits. */
	readonly truncated: boolean;
	/** Path of the file holding the complete text; none when nothing was cut. */
	readonly fullOutputPath: Option.Option<string>;
}

/**
 * Fits tool text within Pi's output limits, saving the complete text when it does not fit.
 *
 * **Details**
 *
 * Text within Pi's default limits (2,000 lines and 50 KB) is returned unchanged. Longer text
 * keeps its beginning, and gains a notice that states what was omitted and where the complete
 * text was saved.
 *
 * @param output - The complete tool text.
 * @param saveAs - Temporary directory prefix and file name for the complete text.
 * @returns The sized text, or fails with `ToolOutputStoreError` when the complete text had to be
 *   saved and could not be. Requires the contextual `ToolOutputStore`.
 */
export const fitTextToModelOutputLimits = Effect.fn("fitTextToModelOutputLimits")(function* (
	output: string,
	saveAs: { readonly directoryPrefix: string; readonly fileName: string },
): Effect.fn.Return<ModelTextOutput, ToolOutputStoreError, ToolOutputStore> {
	const truncation = truncateHead(output, { maxBytes: DEFAULT_MAX_BYTES, maxLines: DEFAULT_MAX_LINES });
	if (!truncation.truncated) {
		return { text: truncation.content, truncated: false, fullOutputPath: Option.none() };
	}

	const store = yield* ToolOutputStore;
	const fullOutputPath = yield* store.saveText({ ...saveAs, content: output });
	const omittedLines = truncation.totalLines - truncation.outputLines;
	const omittedBytes = truncation.totalBytes - truncation.outputBytes;
	const notice =
		`[Output truncated: showing ${truncation.outputLines} of ${truncation.totalLines} lines` +
		` (${formatSize(truncation.outputBytes)} of ${formatSize(truncation.totalBytes)}).` +
		` ${omittedLines} lines (${formatSize(omittedBytes)}) omitted.` +
		` Full output saved to: ${fullOutputPath}]`;
	return { text: `${truncation.content}\n\n${notice}`, truncated: true, fullOutputPath: Option.some(fullOutputPath) };
});
