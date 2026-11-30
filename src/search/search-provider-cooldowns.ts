import { Clock, Context, Duration, Effect, HashMap, Layer, Option, Ref } from "effect";

import type { SearchProviderName } from "./search-provider.ts";

/** Cooldown applied when a rate-limited provider does not say how long to wait. */
export const DEFAULT_SEARCH_PROVIDER_COOLDOWN = Duration.minutes(1);

/** Longest cooldown applied, however long a provider asks callers to wait. */
export const MAX_SEARCH_PROVIDER_COOLDOWN = Duration.minutes(10);

/** Service interface of {@link SearchProviderCooldowns}. */
export interface ISearchProviderCooldowns {
	/**
	 * Puts a provider into cooldown after it rate limited a search.
	 *
	 * @param retryAfter - How long the provider asked callers to wait; none applies
	 *   `DEFAULT_SEARCH_PROVIDER_COOLDOWN`.
	 * @returns The cooldown applied: `retryAfter`, capped at `MAX_SEARCH_PROVIDER_COOLDOWN`.
	 */
	readonly markRateLimited: (
		provider: SearchProviderName,
		retryAfter: Option.Option<Duration.Duration>,
	) => Effect.Effect<Duration.Duration>;
	/**
	 * Selects the providers that may be called now.
	 *
	 * @returns The providers that are not cooling down, in the order given.
	 */
	readonly ready: <P extends { readonly name: SearchProviderName }>(
		providers: ReadonlyArray<P>,
	) => Effect.Effect<ReadonlyArray<P>>;
	/**
	 * Reports how long until at least one of the providers may be called.
	 *
	 * @returns Zero when one is ready now, or when `providers` is empty.
	 */
	readonly timeUntilAnyReady: (
		providers: ReadonlyArray<{ readonly name: SearchProviderName }>,
	) => Effect.Effect<Duration.Duration>;
}

/**
 * Service that remembers which search providers are temporarily rate limited.
 *
 * **Details**
 *
 * The state lives as long as the service, so a provider that answered HTTP 429 is skipped by
 * later searches, without a network call, until its cooldown ends.
 */
export class SearchProviderCooldowns extends Context.Service<SearchProviderCooldowns, ISearchProviderCooldowns>()(
	"pi-web-tools/SearchProviderCooldowns",
) {}

/**
 * Constructs the cooldown tracker with no provider cooling down.
 *
 * **Details**
 *
 * Time is read from the contextual `Clock`, so tests advance it with `TestClock`.
 *
 * @returns The tracker; constructing it never fails.
 */
export const makeSearchProviderCooldowns = Effect.gen(function* () {
	/** Epoch milliseconds at which each provider's cooldown ends. */
	const cooldownEnds = yield* Ref.make(HashMap.empty<SearchProviderName, number>());

	const remaining = (ends: HashMap.HashMap<SearchProviderName, number>, provider: SearchProviderName, now: number) =>
		Math.max(0, Option.getOrElse(HashMap.get(ends, provider), () => 0) - now);

	return SearchProviderCooldowns.of({
		markRateLimited: (provider, retryAfter) =>
			Effect.gen(function* () {
				const cooldown = Duration.min(
					Option.getOrElse(retryAfter, () => DEFAULT_SEARCH_PROVIDER_COOLDOWN),
					MAX_SEARCH_PROVIDER_COOLDOWN,
				);
				const now = yield* Clock.currentTimeMillis;
				yield* Ref.update(cooldownEnds, HashMap.set(provider, now + Duration.toMillis(cooldown)));
				return cooldown;
			}),

		ready: (providers) =>
			Effect.gen(function* () {
				const now = yield* Clock.currentTimeMillis;
				const ends = yield* Ref.get(cooldownEnds);
				return providers.filter((provider) => remaining(ends, provider.name, now) === 0);
			}),

		timeUntilAnyReady: (providers) =>
			Effect.gen(function* () {
				const now = yield* Clock.currentTimeMillis;
				const ends = yield* Ref.get(cooldownEnds);
				const waits = providers.map((provider) => remaining(ends, provider.name, now));
				return Duration.millis(waits.length === 0 ? 0 : Math.min(...waits));
			}),
	});
});

/** Layer that provides the cooldown tracker; it has no dependencies to select. */
export const searchProviderCooldownsLayerWithoutDependencies = Layer.effect(
	SearchProviderCooldowns,
	makeSearchProviderCooldowns,
);

/** Layer that provides the cooldown tracker, starting with no provider cooling down. */
export const searchProviderCooldownsLayer = searchProviderCooldownsLayerWithoutDependencies;
