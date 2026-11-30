import { keyHint, type ThemeColor } from "@earendil-works/pi-coding-agent";

/** The part of Pi's theme the tool renderers use. */
export interface RenderTheme {
	/** Colors text with a theme color. */
	fg(color: ThemeColor, text: string): string;
	/** Makes text bold. */
	bold(text: string): string;
}

/**
 * The part of Pi's tool render context the tool renderers use.
 *
 * **Details**
 *
 * Every field is optional so that hosts of different versions are accepted: `keyHint` exists
 * only on hosts with earendil-works/pi#11630.
 */
export interface ToolRenderHost {
	/** Whether the tool call failed; Pi sets it when `execute` threw. */
	readonly isError?: boolean;
	/** Formats a key hint with the host's own key bindings and styling. */
	readonly keyHint?: (keybinding: "app.tools.expand", description: string) => string;
}

/** One block of tool result content, as Pi stores it. */
export interface RenderedContentBlock {
	readonly type: string;
	readonly text?: string;
}

/**
 * Joins the text blocks of a tool result.
 *
 * @returns The text blocks separated by newlines; empty when there are none.
 */
export const textOfContent = (content: ReadonlyArray<RenderedContentBlock>): string =>
	content.flatMap((block) => (block.type === "text" && block.text !== undefined ? [block.text] : [])).join("\n");

/**
 * Appends a dimmed preview of tool output beneath a result summary line.
 *
 * @param summary - The line or lines already built.
 * @param text - Tool output to preview.
 * @param limits - `maxLines` lines are shown, each cut to `maxColumns` characters; an ellipsis
 *   line marks omitted lines.
 */
export const appendExpandedPreview = (
	summary: string,
	text: string,
	theme: RenderTheme,
	limits: { readonly maxLines: number; readonly maxColumns: number },
): string => {
	const lines = text.split("\n");
	const preview = lines.slice(0, limits.maxLines).map((line) => theme.fg("dim", line.slice(0, limits.maxColumns)));
	const ellipsis = lines.length > limits.maxLines ? [theme.fg("muted", "...")] : [];
	return [summary, ...preview, ...ellipsis].join("\n");
};

/**
 * Appends the "expand for details" key hint to a collapsed result summary.
 *
 * @returns `summary` unchanged when the result is already expanded.
 */
export const appendExpandHint = (summary: string, expanded: boolean, host: ToolRenderHost): string => {
	if (expanded) return summary;
	const hint = host.keyHint ?? keyHint;
	return `${summary} ${hint("app.tools.expand", "for details")}`;
};
