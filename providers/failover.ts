import { err, type Result } from "../result.ts";
import type { SearchProviderName } from "../types.ts";
import type { SearchProviderCooldowns } from "./search-provider-cooldowns.ts";
import type {
	NamedSearchProvider,
	SearchProvider,
	SearchProviderError,
	SearchProviderRequest,
	SearchProviderSuccess,
} from "./types.ts";

/**
 * Try search providers in priority order, skipping any that are cooling down after a rate
 * limit. Only rate limits trigger failover; every other error is returned unchanged.
 */
export class FailoverSearchProvider implements SearchProvider {
	constructor(
		private readonly providers: readonly [NamedSearchProvider, ...NamedSearchProvider[]],
		private readonly cooldowns: SearchProviderCooldowns,
	) {}

	async search(
		input: SearchProviderRequest,
		options: { readonly signal?: AbortSignal } = {},
	): Promise<Result<SearchProviderSuccess, SearchProviderError>> {
		let lastRateLimit: SearchProviderError | undefined;

		for (const provider of this.cooldowns.order(this.providers)) {
			const result = await provider.search(input, options);
			if (result._tag === "ok" || result.error._tag !== "SearchProviderRateLimited") {
				return result;
			}
			this.cooldowns.markRateLimited(provider.name, result.error.retryAfterMs);
			lastRateLimit = result.error;
		}

		// Reaching here means every provider is now cooling down.
		if (this.providers.length === 1 && lastRateLimit) return err(lastRateLimit);
		return err({ _tag: "SearchProvidersRateLimited", providers: this.providers.map(nameOf) });
	}
}

function nameOf(provider: NamedSearchProvider): SearchProviderName {
	return provider.name;
}
