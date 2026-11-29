import { err, type Result } from "../result.ts";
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
 * limit. Also used with a single provider so repeated calls during a cooldown fail fast
 * without hitting the network.
 *
 * - Rate limit: put the provider in cooldown and try the next one.
 * - Unrecognized response: try the next one (no cooldown; it may be a one-off).
 * - Any other error: return it unchanged.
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
		const ready = this.cooldowns.ready(this.providers);
		if (ready.length === 0) return err(this.#allRateLimited());

		let lastRateLimit: SearchProviderError | undefined;
		let lastUnrecognized: SearchProviderError | undefined;

		for (const provider of ready) {
			const result = await provider.search(input, options);
			if (result._tag === "ok") return result;

			const error = result.error;
			if (error._tag === "SearchProviderRateLimited") {
				const retryAfterMs = this.cooldowns.markRateLimited(provider.name, error.retryAfterMs);
				lastRateLimit = { ...error, retryAfterMs };
				continue;
			}
			if (error._tag === "SearchProviderNoRecognizedResults") {
				lastUnrecognized = error;
				continue;
			}
			return result;
		}

		if (lastUnrecognized) return err(lastUnrecognized);
		if (this.providers.length === 1 && lastRateLimit) return err(lastRateLimit);
		return err(this.#allRateLimited());
	}

	#allRateLimited(): SearchProviderError {
		return {
			_tag: "SearchProvidersRateLimited",
			providers: this.providers.map((provider) => provider.name),
			retryAfterMs: this.cooldowns.msUntilAnyReady(this.providers),
		};
	}
}
