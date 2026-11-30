/**
 * What Pi registers for `webfetch` at startup: its name, guidance, parameter JSON Schema, and
 * renderers. Effect-free on purpose; the code that runs a call (`webfetch-tool.ts`, Effect, the
 * fetch services) is imported on the first call. `test/conventions/startup-imports.test.ts`
 * enforces the split, and `test/pi/webfetch-tool.test.ts` checks the JSON Schema against the
 * Effect Schema the call decodes with.
 */
import { formatSize, type ToolDefinition } from "@earendil-works/pi-coding-agent";
import { Text } from "@earendil-works/pi-tui";
import type { JsonSchema } from "effect";

import { redactUrlCredentialsForDisplay } from "../http/display-url.ts";
import {
	appendExpandedPreview,
	appendExpandHint,
	type RenderedContentBlock,
	type RenderTheme,
	readCallPreview,
	textOfContent,
	type ToolRenderHost,
} from "./render.ts";
import type { WebFetchDetails } from "./webfetch-tool.ts";

/** Name the model calls the tool by. */
export const WEB_FETCH_TOOL_NAME = "webfetch";

/** JSON Schema Pi advertises for `webfetch`'s parameters; equal to `toolParametersJsonSchema(WebFetchParameters)`. */
export const webFetchParametersJsonSchema: JsonSchema.JsonSchema = {
	type: "object",
	properties: {
		url: { type: "string", description: "The http:// or https:// URL to fetch." },
		format: {
			type: "string",
			enum: ["markdown", "text", "html"],
			description: "Return format. Defaults to the web-tools fetch default format setting.",
		},
		timeout: {
			type: "number",
			description: "Optional timeout in seconds. Overrides the web-tools fetch timeout setting.",
		},
	},
	required: ["url"],
};

/** The `execute` of the `webfetch` tool definition. */
export type WebFetchExecute = ToolDefinition<JsonSchema.JsonSchema, WebFetchDetails>["execute"];

/**
 * Creates the `webfetch` tool definition registered with Pi.
 *
 * @param execute - Runs one call; the extension passes one that loads the fetch code on first use.
 */
export const webFetchToolDefinition = (
	execute: WebFetchExecute,
): ToolDefinition<JsonSchema.JsonSchema, WebFetchDetails> => ({
	name: WEB_FETCH_TOOL_NAME,
	label: "Web Fetch",
	description:
		"Fetch a single URL and return readable markdown, text, raw HTML/source, PDF text, or an inline raster image.",
	promptSnippet: "Fetch one public URL as markdown, text, html, PDF text, or an inline raster image",
	promptGuidelines: [
		"Use webfetch when the user provides a URL or after websearch identifies a page to inspect.",
		"Prefer webfetch format=markdown unless the user explicitly wants plain text or raw source.",
	],
	parameters: webFetchParametersJsonSchema,
	execute,
	renderCall: (rawArguments, theme) => renderWebFetchCall(rawArguments, theme),
	renderResult: (result, options, theme, context) => renderWebFetchResult(result, options, theme, context),
});

/**
 * Draws the one-line summary of a `webfetch` call.
 *
 * @param rawArguments - The call's arguments, which may be incomplete while the model writes them.
 */
export const renderWebFetchCall = (rawArguments: unknown, theme: RenderTheme): Text => {
	const preview = readCallPreview(rawArguments, { url: "string", format: "string" });
	const rawUrl = preview.get("url");
	const rawFormat = preview.get("format");
	const url = typeof rawUrl === "string" ? redactUrlCredentialsForDisplay(rawUrl) : "";
	const format = typeof rawFormat === "string" && rawFormat !== "markdown" ? theme.fg("muted", ` (${rawFormat})`) : "";
	return new Text(`${theme.fg("toolTitle", theme.bold(`${WEB_FETCH_TOOL_NAME} `))}${theme.fg("accent", url)}${format}`, 0, 0);
};

/**
 * Draws a `webfetch` result: a status line, and a content preview when expanded.
 *
 * @param result - Content and details of the result; `details` is absent when the call failed.
 * @param host - Pi's render context; `isError` marks a failed call.
 */
export const renderWebFetchResult = (
	result: { readonly content: ReadonlyArray<RenderedContentBlock>; readonly details?: WebFetchDetails | undefined },
	options: { readonly expanded: boolean; readonly isPartial: boolean },
	theme: RenderTheme,
	host: ToolRenderHost,
): Text => {
	if (options.isPartial) return new Text(theme.fg("warning", "Fetching..."), 0, 0);
	if (host.isError === true) {
		return new Text(theme.fg("error", `✗ ${textOfContent(result.content) || "Fetch failed"}`), 0, 0);
	}

	const details = result.details;
	const summary = [
		theme.fg("success", "✓ Fetched"),
		details?.mime ? theme.fg("muted", ` (${details.mime})`) : "",
		details?.bytes ? theme.fg("dim", ` ${formatSize(details.bytes)}`) : "",
		details?.truncated === true ? theme.fg("warning", " [truncated]") : "",
		details?.image === true ? theme.fg("muted", " [image]") : "",
	].join("");
	if (!options.expanded) return new Text(appendExpandHint(summary, false, host), 0, 0);

	const body =
		details?.image === true
			? `${summary}\n${theme.fg("dim", `Image URL: ${details.finalUrl}`)}`
			: appendExpandedPreview(summary, textOfContent(result.content), theme, { maxLines: 12, maxColumns: 220 });
	const fullOutput =
		details?.fullOutputPath === undefined ? "" : `\n${theme.fg("dim", `Full output: ${details.fullOutputPath}`)}`;
	return new Text(`${body}${fullOutput}`, 0, 0);
};
