import { assert, describe, it } from "@effect/vitest";
import { Duration, Effect, Option, Schema } from "effect";
import { TestClock } from "effect/testing";

import {
	DEFAULT_SEARCH_PROVIDER_COOLDOWN,
	MAX_SEARCH_PROVIDER_COOLDOWN,
	SearchProviderCooldowns,
	searchProviderCooldownsLayer,
} from "../../src/search/search-provider-cooldowns.ts";
import type { SearchProviderName } from "../../src/search/search-provider.ts";

const exa = { name: "exa" } as const;
const parallel = { name: "parallel" } as const;
const both = [exa, parallel];

const readyNames = (providers: ReadonlyArray<{ readonly name: SearchProviderName }>) =>
	Effect.flatMap(SearchProviderCooldowns, (cooldowns) =>
		Effect.map(cooldowns.ready(providers), (ready) => ready.map((provider) => provider.name)),
	);

const secondsUntilAnyReady = (providers: ReadonlyArray<{ readonly name: SearchProviderName }>) =>
	Effect.flatMap(SearchProviderCooldowns, (cooldowns) =>
		Effect.map(cooldowns.timeUntilAnyReady(providers), Duration.toSeconds),
	);

const markRateLimited = (provider: SearchProviderName, retryAfterSeconds?: number) =>
	Effect.flatMap(SearchProviderCooldowns, (cooldowns) =>
		cooldowns.markRateLimited(provider, Option.map(Option.fromNullishOr(retryAfterSeconds), Duration.seconds)),
	);

describe("SearchProviderCooldowns", () => {
	it.effect("starts with every provider ready, in the order given", () =>
		Effect.gen(function* () {
			assert.deepStrictEqual(yield* readyNames(both), ["exa", "parallel"]);
			assert.deepStrictEqual(yield* readyNames([parallel, exa]), ["parallel", "exa"]);
			assert.strictEqual(yield* secondsUntilAnyReady(both), 0);
		}).pipe(Effect.provide(searchProviderCooldownsLayer)),
	);

	it.effect("skips a rate-limited provider until its cooldown has fully passed", () =>
		Effect.gen(function* () {
			yield* markRateLimited("exa", 30);

			assert.deepStrictEqual(yield* readyNames(both), ["parallel"]);
			yield* TestClock.adjust("29999 millis");
			assert.deepStrictEqual(yield* readyNames(both), ["parallel"]);
			yield* TestClock.adjust("1 millis");
			assert.deepStrictEqual(yield* readyNames(both), ["exa", "parallel"]);
		}).pipe(Effect.provide(searchProviderCooldownsLayer)),
	);

	it.effect("reports the time until the soonest provider recovers", () =>
		Effect.gen(function* () {
			yield* markRateLimited("exa", 120);
			yield* markRateLimited("parallel", 45);

			assert.strictEqual(yield* secondsUntilAnyReady(both), 45);
			assert.strictEqual(yield* secondsUntilAnyReady([exa]), 120);
			yield* TestClock.adjust("40 seconds");
			assert.strictEqual(yield* secondsUntilAnyReady(both), 5);
			assert.strictEqual(yield* secondsUntilAnyReady([]), 0);
		}).pipe(Effect.provide(searchProviderCooldownsLayer)),
	);

	it.effect("applies a default cooldown when the provider names no wait, and caps a long one", () =>
		Effect.gen(function* () {
			assert.deepStrictEqual(yield* markRateLimited("exa"), DEFAULT_SEARCH_PROVIDER_COOLDOWN);
			assert.deepStrictEqual(yield* markRateLimited("parallel", 86_400), MAX_SEARCH_PROVIDER_COOLDOWN);
			assert.deepStrictEqual(yield* markRateLimited("parallel", 0), Duration.zero);
		}).pipe(Effect.provide(searchProviderCooldownsLayer)),
	);

	it.effect("replaces an earlier cooldown with the newest one", () =>
		Effect.gen(function* () {
			yield* markRateLimited("exa", 300);
			yield* markRateLimited("exa", 10);

			assert.strictEqual(yield* secondsUntilAnyReady([exa]), 10);
		}).pipe(Effect.provide(searchProviderCooldownsLayer)),
	);

	it.effect.prop(
		"keeps a provider out for exactly its capped cooldown, whatever wait the provider asks for",
		{
			retryAfterSeconds: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 100_000 })),
			provider: Schema.Literals(["exa", "parallel"]),
		},
		({ retryAfterSeconds, provider }) =>
			Effect.gen(function* () {
				const applied = yield* markRateLimited(provider, retryAfterSeconds);

				const expectedSeconds = Math.min(retryAfterSeconds, Duration.toSeconds(MAX_SEARCH_PROVIDER_COOLDOWN));
				assert.strictEqual(Duration.toSeconds(applied), expectedSeconds);
				assert.strictEqual(yield* secondsUntilAnyReady([{ name: provider }]), expectedSeconds);

				yield* TestClock.adjust(Duration.subtract(applied, Duration.millis(1)));
				assert.deepStrictEqual(yield* readyNames([{ name: provider }]), []);
				yield* TestClock.adjust("1 millis");
				assert.deepStrictEqual(yield* readyNames([{ name: provider }]), [provider]);
			}).pipe(Effect.provide(searchProviderCooldownsLayer)),
	);
});
