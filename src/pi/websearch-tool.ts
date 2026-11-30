import type { ToolDefinition } from "@earendil-works/pi-coding-agent";
import { Text } from "@earendil-works/pi-tui";
import { Effect, type JsonSchema, Layer, Option, Schema } from "effect";

import { webToolsTelemetryLayer } from "../observability/web-tools-telemetry.ts";
import {
	parseSearchQuery,
	SEARCH_DEPTHS,
	SEARCH_PROVIDER_NAMES,
	type SearchProviderError,
	searchProviderFailed,
	type SearchRequest,
	SearchResult,
} from "../search/search-provider.ts";
import {
	type WebSearchConfigurationError,
	WebSearchSettings,
	webSearchSettingsLayer,
} from "../search/web-search-settings.ts";
import { type WebSearchOutcome, WebSearcher, webSearcherLayer } from "../search/web-searcher.ts";
import { fitTextToModelOutputLimits } from "./model-text-output.ts";
import { clampToIntegerRange, type IntegerRange } from "./numeric-arguments.ts";
import { toolArgumentsDecoder, toolArgumentsInvalid, toolParametersJsonSchema } from "./pi-tool-arguments.ts";
import type { PiToolRunner } from "./pi-tool-runner.ts";
import {
	appendExpandedPreview,
	appendExpandHint,
	type RenderedContentBlock,
	type RenderTheme,
	textOfContent,
	type ToolRenderHost,
} from "./render.ts";
import { withToolDeadline } from "./tool-deadline.ts";
import { ToolOutputStore, toolOutputStoreLayer } from "./tool-output-store.ts";

/** Name the model calls the tool by. */
export const WEB_SEARCH_TOOL_NAME = "websearch";

/** Result counts a `websearch` call may ask for through its `maxResults` argument. */
export const WEB_SEARCH_MAX_RESULTS: IntegerRange = { min: 1, max: 20 };

const WebSearchParameters = Schema.Struct({
	query: Schema.String.annotate({ description: "Search query." }),
	maxResults: Schema.optionalKey(
		Schema.Finite.annotate({
			description: "Maximum number of results to return. Overrides the web-tools search default max results setting.",
		}),
	),
	depth: Schema.optionalKey(
		Schema.Literals(SEARCH_DEPTHS).annotate({
			description: "Search depth. Overrides the web-tools search default depth setting. Provider support may vary.",
		}),
	),
});

const decodeWebSearchArguments = toolArgumentsDecoder(WEB_SEARCH_TOOL_NAME, WebSearchParameters);

/** Arguments as far as they are known while the model is still writing the tool call. */
const WebSearchCallPreview = Schema.Struct({
	query: Schema.optionalKey(Schema.String),
	depth: Schema.optionalKey(Schema.String),
	maxResults: Schema.optionalKey(Schema.Number),
});
const decodeWebSearchCallPreview = Schema.decodeUnknownOption(WebSearchCallPreview);

const WebSearchDetails = Schema.Struct({
	query: Schema.String,
	depth: Schema.Literals(SEARCH_DEPTHS),
	maxResults: Schema.Number,
	provider: Schema.Literals(SEARCH_PROVIDER_NAMES),
	resultCount: Schema.Number,
	truncated: Schema.OptionFromOptionalKey(Schema.Boolean),
	fullOutputPath: Schema.OptionFromOptionalKey(Schema.String),
	results: Schema.Array(SearchResult),
});
const encodeWebSearchDetails = Schema.encodeSync(WebSearchDetails);

/**
 * Structured details Pi stores with a `websearch` result and passes back to `renderResult`.
 *
 * **Details**
 *
 * `provider` is the provider that served the results, or the primary provider in the progress
 * update sent before the search runs. `truncated` and `fullOutputPath` are absent from that
 * update.
 */
export type WebSearchDetails = typeof WebSearchDetails.Encoded;

type WebSearchToolResult = Awaited<ReturnType<ToolDefinition<JsonSchema.JsonSchema, WebSearchDetails>["execute"]>>;

/** Callback Pi supplies to show progress while a call runs; none when the host shows no progress. */
type WebSearchProgress = Option.Option<(update: WebSearchToolResult) => void>;

/**
 * Formats search results as URL-forward text for a model to read.
 *
 * @param query - The query the results answer.
 * @param results - Normalized results, in ranked order.
 * @returns A numbered list with each result's URL and whichever of its date, source, score, and
 *   snippet are known; a "No results found." line when `results` is empty.
 */
export const formatSearchResults = (query: string, results: ReadonlyArray<SearchResult>): string => {
	if (results.length === 0) return `Search results for: ${query}\n\nNo results found.`;
	const entries = results.map((result, index) =>
		[
			`${index + 1}. ${result.title}`,
			`   URL: ${result.url}`,
			...Option.toArray(Option.map(result.publishedAt, (publishedAt) => `   Published: ${publishedAt}`)),
			...Option.toArray(Option.map(result.source, (source) => `   Source: ${source}`)),
			...Option.toArray(Option.map(result.score, (score) => `   Score: ${score}`)),
			...Option.toArray(Option.map(result.snippet, (snippet) => `   Snippet: ${snippet}`)),
		].join("\n"),
	);
	return [`Search results for: ${query}`, ...entries].join("\n\n");
};

const toToolResult = Effect.fnUntraced(function* (search: SearchRequest, outcome: WebSearchOutcome) {
	const output = yield* fitTextToModelOutputLimits(formatSearchResults(search.query, outcome.results), {
		directoryPrefix: "pi-websearch-",
		fileName: "output.txt",
	});
	return {
		content: [{ type: "text", text: output.text }],
		details: encodeWebSearchDetails({
			query: search.query,
			depth: search.depth,
			maxResults: search.maxResults,
			provider: outcome.provider,
			resultCount: outcome.results.length,
			truncated: Option.some(output.truncated),
			fullOutputPath: output.fullOutputPath,
			results: outcome.results,
		}),
	} satisfies WebSearchToolResult;
});

/**
 * Saves the raw provider text behind an unrecognized-response failure and names the file in the
 * error, so the provider's new format can be diagnosed.
 *
 * **Details**
 *
 * When the text cannot be saved, the original failure is returned unchanged: the diagnosis aid
 * must not replace the real error.
 */
const withSavedUnrecognizedResponse = (error: SearchProviderError) =>
	Effect.gen(function* () {
		if (error.reason !== "NoRecognizedResults" || Option.isNone(error.responseText)) return yield* error;
		const store = yield* ToolOutputStore;
		const saved = yield* Effect.option(
			store.saveText({
				directoryPrefix: "pi-websearch-",
				fileName: `unrecognized-${error.provider}-response.txt`,
				content: error.responseText.value,
			}),
		);
		if (Option.isNone(saved)) return yield* error;
		return yield* searchProviderFailed(error.provider, "NoRecognizedResults", {
			responseText: error.responseText.value,
			savedResponsePath: saved.value,
		});
	});

/**
 * Runs one `websearch` call: decodes its arguments, searches, and shapes the result for Pi.
 *
 * **Details**
 *
 * `maxResults` is rounded and clamped to `WEB_SEARCH_MAX_RESULTS`. The whole call is bounded by
 * `WebSearchSettings.timeout`.
 *
 * @param rawArguments - Arguments exactly as the model wrote them.
 * @param onProgress - Receives one update, sent before the search starts.
 * @returns The Pi tool result, or fails with `ToolArgumentsInvalidError`, a `WebSearchError`,
 *   `ToolOutputStoreError`, or `ToolDeadlineExceededError`. Requires `WebSearcher`,
 *   `WebSearchSettings`, and `ToolOutputStore`.
 */
export const executeWebSearch = Effect.fn("WebSearchTool.execute")(function* (
	rawArguments: unknown,
	onProgress: WebSearchProgress,
) {
	const settings = yield* WebSearchSettings;
	const args = yield* decodeWebSearchArguments(rawArguments);
	const query = parseSearchQuery(args.query);
	if (Option.isNone(query)) {
		return yield* toolArgumentsInvalid(WEB_SEARCH_TOOL_NAME, ["query: Search query cannot be empty"]);
	}
	const search: SearchRequest = {
		query: query.value,
		maxResults: clampToIntegerRange(args.maxResults ?? settings.defaultMaxResults, WEB_SEARCH_MAX_RESULTS),
		depth: args.depth ?? settings.defaultDepth,
	};
	yield* Effect.annotateCurrentSpan({
		"websearch.max_results": search.maxResults,
		"websearch.depth": search.depth,
		"websearch.query_length": search.query.length,
	});

	if (Option.isSome(onProgress)) {
		onProgress.value({
			content: [{ type: "text", text: `Searching for ${JSON.stringify(search.query)}...` }],
			details: {
				query: search.query,
				depth: search.depth,
				maxResults: search.maxResults,
				provider: settings.providers[0].name,
				resultCount: 0,
				results: [],
			},
		});
	}

	const searcher = yield* WebSearcher;
	return yield* searcher.search(search).pipe(
		Effect.catchTag("SearchProviderError", withSavedUnrecognizedResponse),
		Effect.flatMap((outcome) => toToolResult(search, outcome)),
		withToolDeadline({
			operation: WEB_SEARCH_TOOL_NAME,
			timeout: settings.timeout,
			message: (seconds) =>
				`Web search timed out after ${seconds}s. Retry once, or use webfetch on known URLs.`,
		}),
	);
});

/** Every service a `websearch` call requires. */
export type WebSearchToolServices = WebSearcher | WebSearchSettings | ToolOutputStore;

/**
 * Layer that provides everything `websearch` needs in production, with telemetry.
 *
 * **Details**
 *
 * Building it fails with `WebSearchConfigurationError` when the environment does not configure
 * the primary provider; `webfetch` has its own layer and keeps working.
 */
export const webSearchToolLayer: Layer.Layer<WebSearchToolServices, WebSearchConfigurationError> = Layer.mergeAll(
	webSearcherLayer,
	webSearchSettingsLayer,
	toolOutputStoreLayer,
).pipe(Layer.provideMerge(webToolsTelemetryLayer));

/**
 * Creates the `websearch` tool definition registered with Pi.
 *
 * @param runner - Runs the tool's effects; the extension owns and disposes it.
 */
export const webSearchTool = (
	runner: PiToolRunner<WebSearchToolServices>,
): ToolDefinition<JsonSchema.JsonSchema, WebSearchDetails> => ({
	name: WEB_SEARCH_TOOL_NAME,
	label: "Web Search",
	description: "Search the public web for current information and candidate URLs to inspect with webfetch.",
	promptSnippet: "Search the public web for current information and relevant URLs",
	promptGuidelines: [
		"Use websearch when the user needs current public-web information or when the right URL is not yet known.",
		"After picking a promising result, use webfetch on that URL for deeper inspection.",
	],
	parameters: toolParametersJsonSchema(WebSearchParameters),

	execute: (_toolCallId, rawArguments, signal, onUpdate) =>
		runner.run(executeWebSearch(rawArguments, Option.fromNullishOr(onUpdate)), {
			signal,
			cancelledMessage: "Web search cancelled",
			defectMessage: "Web search failed unexpectedly. This is a bug in pi-web-tools; use webfetch on known URLs for now.",
		}),

	renderCall: (rawArguments, theme) => renderWebSearchCall(rawArguments, theme),
	renderResult: (result, options, theme, context) => renderWebSearchResult(result, options, theme, context),
});

/**
 * Draws the one-line summary of a `websearch` call.
 *
 * @param rawArguments - The call's arguments, which may be incomplete while the model writes them.
 */
export const renderWebSearchCall = (rawArguments: unknown, theme: RenderTheme): Text => {
	const preview = Option.getOrElse(decodeWebSearchCallPreview(rawArguments), () => ({}));
	const query = theme.fg("accent", JSON.stringify("query" in preview ? preview.query : ""));
	const depth = "depth" in preview && preview.depth !== "auto" ? theme.fg("muted", ` (${preview.depth})`) : "";
	const limit = "maxResults" in preview ? theme.fg("dim", ` limit=${preview.maxResults}`) : "";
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
