/**
 * What Pi registers for `websearch` at startup: its name, guidance, parameter JSON Schema, and
 * renderers. Effect-free on purpose; the code that runs a call (`websearch-tool.ts`, Effect, the
 * search services) is imported on the first call. `test/conventions/startup-imports.test.ts`
 * enforces the split, and `test/pi/websearch-tool.test.ts` checks the JSON Schema against the
 * Effect Schema the call decodes with.
 */
import type { ToolDefinition } from "@earendil-works/pi-coding-agent";
import { Text } from "@earendil-works/pi-tui";
import type { JsonSchema } from "effect";

import {
	appendExpandedPreview,
	appendExpandHint,
	type RenderedContentBlock,
	type RenderTheme,
	readCallPreview,
	textOfContent,
	type ToolRenderHost,
} from "./render.ts";
import type { WebSearchDetails } from "./websearch-tool.ts";

/** Name the model calls the tool by. */
export const WEB_SEARCH_TOOL_NAME = "websearch";

/** JSON Schema Pi advertises for `websearch`'s parameters; equal to `toolParametersJsonSchema(WebSearchParameters)`. */
export const webSearchParametersJsonSchema: JsonSchema.JsonSchema = {
	type: "object",
	properties: {
		query: { type: "string", description: "Search query." },
		maxResults: {
			type: "number",
			description: "Maximum number of results to return. Overrides the web-tools search default max results setting.",
		},
		depth: {
			type: "string",
			enum: ["auto", "fast", "deep"],
			description: "Search depth. Overrides the web-tools search default depth setting. Provider support may vary.",
		},
	},
	required: ["query"],
};

/** The `execute` of the `websearch` tool definition. */
export type WebSearchExecute = ToolDefinition<JsonSchema.JsonSchema, WebSearchDetails>["execute"];

/**
 * Creates the `websearch` tool definition registered with Pi.
 *
 * @param execute - Runs one call; the extension passes one that loads the search code on first use.
 */
export const webSearchToolDefinition = (
	execute: WebSearchExecute,
): ToolDefinition<JsonSchema.JsonSchema, WebSearchDetails> => ({
	name: WEB_SEARCH_TOOL_NAME,
	label: "Web Search",
	description: "Search the public web for current information and candidate URLs to inspect with webfetch.",
	promptSnippet: "Search the public web for current information and relevant URLs",
	promptGuidelines: [
		"Use websearch when the user needs current public-web information or when the right URL is not yet known.",
		"After picking a promising result, use webfetch on that URL for deeper inspection.",
	],
	parameters: webSearchParametersJsonSchema,
	execute,
	renderCall: (rawArguments, theme) => renderWebSearchCall(rawArguments, theme),
	renderResult: (result, options, theme, context) => renderWebSearchResult(result, options, theme, context),
});

/**
 * Draws the one-line summary of a `websearch` call.
 *
 * @param rawArguments - The call's arguments, which may be incomplete while the model writes them.
 */
export const renderWebSearchCall = (rawArguments: unknown, theme: RenderTheme): Text => {
	const preview = readCallPreview(rawArguments, { query: "string", depth: "string", maxResults: "number" });
	const rawDepth = preview.get("depth");
	const query = theme.fg("accent", JSON.stringify(preview.get("query") ?? ""));
	const depth = typeof rawDepth === "string" && rawDepth !== "auto" ? theme.fg("muted", ` (${rawDepth})`) : "";
	const limit = preview.has("maxResults") ? theme.fg("dim", ` limit=${preview.get("maxResults")}`) : "";
	return new Text(`${theme.fg("toolTitle", theme.bold(`${WEB_SEARCH_TOOL_NAME} `))}${query}${depth}${limit}`, 0, 0);
};

/**
 * Draws a `websearch` result: a status line, and a results preview when expanded.
 *
 * @param result - Content and details of the result; `details` is absent when the call failed.
 * @param host - Pi's render context; `isError` marks a failed call.
 */
export const renderWebSearchResult = (
	result: { readonly content: ReadonlyArray<RenderedContentBlock>; readonly details?: WebSearchDetails | undefined },
	options: { readonly expanded: boolean; readonly isPartial: boolean },
	theme: RenderTheme,
	host: ToolRenderHost,
): Text => {
	if (options.isPartial) return new Text(theme.fg("warning", "Searching..."), 0, 0);
	if (host.isError === true) {
		return new Text(theme.fg("error", `✗ ${textOfContent(result.content) || "Search failed"}`), 0, 0);
	}

	const details = result.details;
	const summary = [
		theme.fg("success", `✓ ${details?.resultCount ?? 0} results`),
		details?.provider ? theme.fg("muted", ` (${details.provider})`) : "",
		details?.truncated === true ? theme.fg("warning", " [truncated]") : "",
	].join("");
	if (!options.expanded) return new Text(appendExpandHint(summary, false, host), 0, 0);

	const body = appendExpandedPreview(summary, textOfContent(result.content), theme, { maxLines: 16, maxColumns: 220 });
	const fullOutput =
		details?.fullOutputPath === undefined ? "" : `\n${theme.fg("dim", `Full output: ${details.fullOutputPath}`)}`;
	return new Text(`${body}${fullOutput}`, 0, 0);
};
