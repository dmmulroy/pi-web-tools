import { Effect } from "effect";

import { parseExaSearchText } from "./exa-results.ts";
import {
	type SearchBackend,
	type SearchDepth,
	type SearchProviderConfig,
	searchProviderFailed,
	type SearchRequest,
} from "./search-provider.ts";
import { SearchProviderMcpClient } from "./search-provider-mcp-client.ts";

/** Name of the search tool on Exa's MCP server. */
const EXA_SEARCH_TOOL = "web_search_exa";

/** Most characters of page context Exa returns per result. */
const EXA_CONTEXT_MAX_CHARACTERS = 2_000;

/**
 * Maps a `websearch` depth to a search type Exa supports.
 *
 * @returns `fast` for `deep`, which Exa's MCP tool no longer offers; otherwise the depth itself.
 */
export const exaSearchType = (depth: SearchDepth): "auto" | "fast" => (depth === "deep" ? "fast" : depth);

/**
 * Creates the search backend that calls Exa through its MCP endpoint.
 *
 * **Details**
 *
 * Exa returns results as labeled text, which `parseExaSearchText` reads. A result with no text
 * at all is a protocol failure; text that holds no readable results, and does not say that
 * nothing was found, fails with `NoRecognizedResults` and keeps the raw text for diagnosis.
 *
 * @param config - Exa endpoint and optional API key.
 * @returns The backend; creating it never fails. Requires the contextual
 *   `SearchProviderMcpClient`.
 */
export const exaSearchBackend = Effect.fnUntraced(function* (config: SearchProviderConfig) {
	const client = yield* SearchProviderMcpClient;

	return {
		name: config.name,
		search: Effect.fn("ExaSearchBackend.search")(function* (request: SearchRequest) {
			const result = yield* client.callTool({
				provider: config,
				tool: EXA_SEARCH_TOOL,
				arguments: {
					query: request.query,
					type: exaSearchType(request.depth),
					numResults: request.maxResults,
					livecrawl: "fallback",
					contextMaxCharacters: EXA_CONTEXT_MAX_CHARACTERS,
				},
			});
			if (result.texts.length === 0) return yield* searchProviderFailed(config.name, "ProtocolInvalid");

			const searchText = result.texts.join("\n\n");
			const parsed = parseExaSearchText(searchText);
			yield* Effect.annotateCurrentSpan({
				"search.results": parsed.results.length,
				"search.discarded_sections": parsed.discardedSections,
			});
			if (parsed.results.length === 0 && !parsed.explicitNoResults) {
				return yield* searchProviderFailed(config.name, "NoRecognizedResults", { responseText: searchText });
			}
			return parsed.results.slice(0, request.maxResults);
		}),
	} satisfies SearchBackend;
});
