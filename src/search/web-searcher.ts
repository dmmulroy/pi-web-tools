import { Context, Effect, Layer, Option, Result } from "effect";

import { SearchBackends, searchBackendsLayer } from "./search-backends.ts";
import {
	type SearchProviderError,
	searchProviderFailed,
	type SearchProviderName,
	type SearchProvidersRateLimitedError,
	searchProvidersRateLimited,
	type SearchRequest,
	type SearchResult,
} from "./search-provider.ts";
import { SearchProviderCooldowns, searchProviderCooldownsLayer } from "./search-provider-cooldowns.ts";

/** Results of one search, with the provider that served them. */
export interface WebSearchOutcome {
	/** Provider that answered, which is a fallback when the primary is rate limited. */
	readonly provider: SearchProviderName;
	/** Normalized results, at most the requested count. */
	readonly results: ReadonlyArray<SearchResult>;
}

/** Every failure a web search can produce. */
export type WebSearchError = SearchProviderError | SearchProvidersRateLimitedError;

/** Service interface of {@link WebSearcher}. */
export interface IWebSearcher {
	/**
	 * Searches the web through the configured providers, failing over between them.
	 *
	 * **Details**
	 *
	 * Providers are tried in priority order, skipping any that are cooling down:
	 *
	 * - a rate limit puts the provider in cooldown and moves on to the next one;
	 * - an unrecognized response moves on to the next one without a cooldown, as it may be a one-off;
	 * - any other failure is returned at once, because another provider would not fix it.
	 *
	 * With a single provider the same rules make repeated calls during a cooldown fail without
	 * a network request.
	 *
	 * @returns The results and the provider that served them, or fails with
	 *   `SearchProvidersRateLimitedError` when every provider is cooling down, or with the
	 *   `SearchProviderError` of the provider that stopped the search.
	 */
	readonly search: (request: SearchRequest) => Effect.Effect<WebSearchOutcome, WebSearchError>;
}

/** Service that runs web searches across the configured providers. */
export class WebSearcher extends Context.Service<WebSearcher, IWebSearcher>()("pi-web-tools/WebSearcher") {}

/**
 * Constructs the web searcher over the contextual backends and cooldown tracker.
 *
 * @returns The searcher; constructing it never fails.
 */
export const makeWebSearcher = Effect.gen(function* () {
	const backends = yield* SearchBackends;
	const cooldowns = yield* SearchProviderCooldowns;
	const providerNames = backends.map((backend) => backend.name);

	const allRateLimited = Effect.map(cooldowns.timeUntilAnyReady(backends), (retryAfter) =>
		searchProvidersRateLimited(providerNames, retryAfter),
	);

	return WebSearcher.of({
		search: Effect.fn("WebSearcher.search")(function* (request: SearchRequest) {
			const ready = yield* cooldowns.ready(backends);
			yield* Effect.annotateCurrentSpan({
				"search.providers.configured": providerNames.join(","),
				"search.providers.ready": ready.map((backend) => backend.name).join(","),
			});

			let lastRateLimit = Option.none<SearchProviderError>();
			let lastUnrecognized = Option.none<SearchProviderError>();
			for (const backend of ready) {
				const attempt = yield* Effect.result(backend.search(request));
				if (Result.isSuccess(attempt)) {
					yield* Effect.annotateCurrentSpan({ "search.provider": backend.name });
					return { provider: backend.name, results: attempt.success } satisfies WebSearchOutcome;
				}

				const failure = attempt.failure;
				switch (failure.reason) {
					case "RateLimited": {
						const cooldown = yield* cooldowns.markRateLimited(backend.name, failure.retryAfter);
						// Re-worded with the cooldown actually applied, which is what the model must wait.
						lastRateLimit = Option.some(
							searchProviderFailed(backend.name, "RateLimited", {
								status: Option.getOrUndefined(failure.status),
								providerMessage: Option.getOrUndefined(failure.providerMessage),
								retryAfter: cooldown,
							}),
						);
						continue;
					}
					case "NoRecognizedResults":
						lastUnrecognized = Option.some(failure);
						continue;
					case "Unavailable":
					case "StatusRejected":
					case "ResponseTooLarge":
					case "ProtocolInvalid":
					case "ProviderReturnedError":
						return yield* failure;
				}
			}

			if (Option.isSome(lastUnrecognized)) return yield* lastUnrecognized.value;
			// A lone provider's own explanation, such as how to raise its limit, is the most useful message.
			if (backends.length === 1 && Option.isSome(lastRateLimit)) return yield* lastRateLimit.value;
			const everyProviderCoolingDown = yield* allRateLimited;
			return yield* everyProviderCoolingDown;
		}),
	});
});

/** Layer that provides the web searcher without selecting backends or a cooldown tracker. */
export const webSearcherLayerWithoutDependencies = Layer.effect(WebSearcher, makeWebSearcher);

/**
 * Layer that provides the web searcher over the providers configured in the environment.
 *
 * **Details**
 *
 * Building it fails with `WebSearchConfigurationError` when the environment does not configure
 * the primary provider.
 */
export const webSearcherLayer = webSearcherLayerWithoutDependencies.pipe(
	Layer.provide([searchBackendsLayer, searchProviderCooldownsLayer]),
);
