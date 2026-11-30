import { Effect, Option, Result, Schema } from "effect";

import { parsePublicHttpUrl } from "../http/public-http-url.ts";
import {
	type SearchBackend,
	type SearchProviderConfig,
	searchProviderFailed,
	type SearchRequest,
	type SearchResult,
} from "./search-provider.ts";
import { SearchProviderMcpClient } from "./search-provider-mcp-client.ts";

/** Name of the search tool on Parallel's MCP server. */
const PARALLEL_SEARCH_TOOL = "web_search";

/** The parts of Parallel's structured search results this package reads. */
const ParallelSearchResults = Schema.Struct({ results: Schema.Array(Schema.Unknown) });
const decodeParallelSearchResults = Schema.decodeUnknownOption(ParallelSearchResults);
const decodeParallelSearchResultsText = Schema.decodeOption(Schema.fromJsonString(ParallelSearchResults));

const nonBlank = (text: string): Option.Option<string> => Option.liftPredicate(text.trim(), (trimmed) => trimmed !== "");

const optionalText = Schema.OptionFromOptionalNullOr(Schema.String);

/** One entry of Parallel's `results`; entries that do not match are skipped. */
const ParallelSearchResult = Schema.Struct({
	url: Schema.String,
	title: optionalText,
	publish_date: optionalText,
	excerpts: Schema.Array(Schema.String),
});
const decodeParallelSearchResult = Schema.decodeUnknownOption(ParallelSearchResult);

const normalizeResult = (entry: unknown): Option.Option<SearchResult> =>
	Option.gen(function* () {
		const result = yield* decodeParallelSearchResult(entry);
		const url = yield* Result.getSuccess(parsePublicHttpUrl(result.url));
		return {
			title: Option.getOrElse(Option.flatMap(result.title, nonBlank), () => url),
			url,
			snippet: nonBlank(result.excerpts.join("\n\n")),
			publishedAt: Option.flatMap(result.publish_date, nonBlank),
			source: Option.some("Parallel"),
			score: Option.none(),
		};
	});

/**
 * Creates the search backend that calls Parallel through its MCP endpoint.
 *
 * **Details**
 *
 * Parallel returns results as structured content, or as the same JSON in a text block. Entries
 * without a public HTTP(S) URL, or in an unexpected shape, are skipped. Parallel has no depth
 * setting, so the request's depth is not sent.
 *
 * @param config - Parallel endpoint and optional API key.
 * @returns The backend; creating it never fails. Requires the contextual
 *   `SearchProviderMcpClient`.
 */
export const parallelSearchBackend = Effect.fnUntraced(function* (config: SearchProviderConfig) {
	const client = yield* SearchProviderMcpClient;

	return {
		name: config.name,
		search: Effect.fn("ParallelSearchBackend.search")(function* (request: SearchRequest) {
			const result = yield* client.callTool({
				provider: config,
				tool: PARALLEL_SEARCH_TOOL,
				arguments: { objective: request.query, search_queries: [request.query] },
			});
			const payload = Option.orElse(Option.flatMap(result.structuredContent, decodeParallelSearchResults), () =>
				Option.flatMap(Option.fromNullishOr(result.texts[0]), decodeParallelSearchResultsText),
			);
			if (Option.isNone(payload)) return yield* searchProviderFailed(config.name, "ProtocolInvalid");

			const results = payload.value.results.flatMap((entry) => Option.toArray(normalizeResult(entry)));
			yield* Effect.annotateCurrentSpan({
				"search.results": results.length,
				"search.discarded_entries": payload.value.results.length - results.length,
			});
			return results.slice(0, request.maxResults);
		}),
	} satisfies SearchBackend;
});
