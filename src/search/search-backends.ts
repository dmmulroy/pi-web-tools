import { Array as Arr, Context, Effect, Layer } from "effect";

import { exaSearchBackend } from "./exa-search-backend.ts";
import { parallelSearchBackend } from "./parallel-search-backend.ts";
import type { SearchBackend, SearchProviderConfig } from "./search-provider.ts";
import { type SearchProviderMcpClient, searchProviderMcpClientLayer } from "./search-provider-mcp-client.ts";
import { WebSearchSettings, webSearchSettingsLayer } from "./web-search-settings.ts";

/** The configured search backends in priority order: the primary first, then fallbacks. */
export type ISearchBackends = Arr.NonEmptyReadonlyArray<SearchBackend>;

/** Service that holds the search backends a search may be served by. */
export class SearchBackends extends Context.Service<SearchBackends, ISearchBackends>()(
	"pi-web-tools/SearchBackends",
) {}

const backendFor = (config: SearchProviderConfig): Effect.Effect<SearchBackend, never, SearchProviderMcpClient> => {
	switch (config.name) {
		case "exa":
			return exaSearchBackend(config);
		case "parallel":
			return parallelSearchBackend(config);
	}
};

/**
 * Constructs one backend per configured provider, keeping the configured order.
 *
 * @returns The backends; constructing them never fails.
 */
export const makeSearchBackends = Effect.gen(function* () {
	const settings = yield* WebSearchSettings;
	const [primary, ...fallbacks] = settings.providers;
	return SearchBackends.of([yield* backendFor(primary), ...(yield* Effect.forEach(fallbacks, backendFor))]);
});

/** Layer that provides the configured backends without selecting settings or an MCP client. */
export const searchBackendsLayerWithoutDependencies = Layer.effect(SearchBackends, makeSearchBackends);

/**
 * Layer that provides the backends configured in the environment, calling providers over `fetch`.
 *
 * **Details**
 *
 * Building it fails with `WebSearchConfigurationError` when the environment does not configure
 * the primary provider.
 */
export const searchBackendsLayer = searchBackendsLayerWithoutDependencies.pipe(
	Layer.provide([webSearchSettingsLayer, searchProviderMcpClientLayer]),
);
