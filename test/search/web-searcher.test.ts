import { assert, describe, it } from "@effect/vitest";
import { Arbitrary, Array as Arr, Duration, Effect, Layer, Option, Schema } from "effect";
import { TestClock } from "effect/testing";

import type { SearchProviderName } from "../../src/search/search-provider.ts";
import { searchProviderCooldownsLayer } from "../../src/search/search-provider-cooldowns.ts";
import { WebSearcher, webSearcherLayerWithoutDependencies } from "../../src/search/web-searcher.ts";
import {
	SearchBackendScript,
	type ScriptedOutcome,
	scriptedSearchBackendsLayer,
} from "../support/scripted-search-backends.ts";
import { searchRequest, searchResult } from "../support/search-fixtures.ts";

const searcherLayer = (providers: Arr.NonEmptyReadonlyArray<SearchProviderName>) =>
	webSearcherLayerWithoutDependencies.pipe(
		Layer.provideMerge(Layer.merge(scriptedSearchBackendsLayer(providers), searchProviderCooldownsLayer)),
	);

const search = Effect.flatMap(WebSearcher, (searcher) => searcher.search(searchRequest()));

const answerWith = (provider: SearchProviderName, outcome: ScriptedOutcome) =>
	Effect.flatMap(SearchBackendScript, (script) => script.answerWith(provider, outcome));

const calls = Effect.flatMap(SearchBackendScript, (script) => script.calls);

const someResults = [searchResult("Effect", "https://effect.website/")];

describe("WebSearcher.search", () => {
	it.effect("serves from the primary provider when it answers", () =>
		Effect.gen(function* () {
			yield* answerWith("exa", { _tag: "Results", results: someResults });

			const outcome = yield* search;

			assert.deepStrictEqual(outcome, { provider: "exa", results: someResults });
			assert.deepStrictEqual(yield* calls, ["exa"]);
		}).pipe(Effect.provide(searcherLayer(["exa", "parallel"]))),
	);

	it.effect("fails over on a rate limit, then skips the limited provider until its cooldown ends", () =>
		Effect.gen(function* () {
			yield* answerWith("exa", { _tag: "RateLimited", retryAfterSeconds: 30 });

			assert.strictEqual((yield* search).provider, "parallel");
			assert.strictEqual((yield* search).provider, "parallel");
			// The second search did not ask Exa again.
			assert.deepStrictEqual(yield* calls, ["exa", "parallel", "parallel"]);

			yield* answerWith("exa", { _tag: "Results", results: someResults });
			yield* TestClock.adjust("30 seconds");
			assert.strictEqual((yield* search).provider, "exa");
		}).pipe(Effect.provide(searcherLayer(["exa", "parallel"]))),
	);

	it.effect("fails over on an unrecognized response without a cooldown", () =>
		Effect.gen(function* () {
			yield* answerWith("exa", { _tag: "Unrecognized" });

			assert.strictEqual((yield* search).provider, "parallel");
			assert.strictEqual((yield* search).provider, "parallel");
			// Exa is asked again each time: an unrecognized response may be a one-off.
			assert.deepStrictEqual(yield* calls, ["exa", "parallel", "exa", "parallel"]);
		}).pipe(Effect.provide(searcherLayer(["exa", "parallel"]))),
	);

	it.effect("returns any other failure at once, without trying the fallback", () =>
		Effect.gen(function* () {
			yield* answerWith("exa", { _tag: "Unavailable" });

			const error = yield* Effect.flip(search);

			assert.strictEqual(error._tag === "SearchProviderError" && error.reason, "Unavailable");
			assert.deepStrictEqual(yield* calls, ["exa"]);
		}).pipe(Effect.provide(searcherLayer(["exa", "parallel"]))),
	);

	it.effect("reports the unrecognized response when no provider could serve the search", () =>
		Effect.gen(function* () {
			yield* answerWith("exa", { _tag: "Unrecognized", responseText: "new format" });
			yield* answerWith("parallel", { _tag: "RateLimited" });

			const error = yield* Effect.flip(search);

			assert.strictEqual(error._tag === "SearchProviderError" && error.reason, "NoRecognizedResults");
			assert.strictEqual(error._tag === "SearchProviderError" && error.provider, "exa");
		}).pipe(Effect.provide(searcherLayer(["exa", "parallel"]))),
	);

	it.effect("names every provider and the soonest recovery when all are rate limited, then fails without calling them", () =>
		Effect.gen(function* () {
			yield* answerWith("exa", { _tag: "RateLimited", retryAfterSeconds: 120 });
			yield* answerWith("parallel", { _tag: "RateLimited", retryAfterSeconds: 45 });

			const first = yield* Effect.flip(search);
			yield* TestClock.adjust("5 seconds");
			const second = yield* Effect.flip(search);

			assert.strictEqual(
				first.message,
				"All configured search providers (exa, parallel) are rate limited. Do not retry websearch for ~45s; it will fail until then. Meanwhile use webfetch on known URLs or continue without search.",
			);
			assert.strictEqual(second._tag, "SearchProvidersRateLimitedError");
			if (second._tag === "SearchProvidersRateLimitedError") {
				assert.strictEqual(Duration.toSeconds(second.retryAfter), 40);
				assert.deepStrictEqual(second.providers, ["exa", "parallel"]);
			}
			// The second search made no provider call at all.
			assert.deepStrictEqual(yield* calls, ["exa", "parallel"]);
		}).pipe(Effect.provide(searcherLayer(["exa", "parallel"]))),
	);

	it.effect("keeps a lone provider's own explanation, with the cooldown actually applied", () =>
		Effect.gen(function* () {
			yield* answerWith("exa", {
				_tag: "RateLimited",
				retryAfterSeconds: 86_400,
				providerMessage: "Free tier exhausted. Add an API key.",
			});

			const first = yield* Effect.flip(search);
			const second = yield* Effect.flip(search);

			assert.strictEqual(
				first.message,
				"Exa (429): Free tier exhausted. Add an API key. Do not retry websearch for ~600s; it will fail until then. Meanwhile use webfetch on known URLs or continue without search.",
			);
			assert.deepStrictEqual(first._tag === "SearchProviderError" ? first.retryAfter : Option.none(), Option.some(Duration.minutes(10)));
			assert.strictEqual(
				second.message,
				"Search provider exa is rate limited. Do not retry websearch for ~600s; it will fail until then. Meanwhile use webfetch on known URLs or continue without search.",
			);
			assert.deepStrictEqual(yield* calls, ["exa"]);
		}).pipe(Effect.provide(searcherLayer(["exa"]))),
	);
});

/**
 * Model-based check: a sequence of searches, with scripted provider answers and time passing
 * between them, must match a small reference model of failover and cooldowns.
 */
describe("WebSearcher failover against a reference model", () => {
	const PROVIDERS = ["exa", "parallel"] as const;

	const Outcome = Schema.Union([
		Schema.Struct({ _tag: Schema.tag("Results") }),
		Schema.Struct({
			_tag: Schema.tag("RateLimited"),
			retryAfterSeconds: Schema.UndefinedOr(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 2_000 }))),
		}),
		Schema.Struct({ _tag: Schema.tag("Unrecognized") }),
		Schema.Struct({ _tag: Schema.tag("Unavailable") }),
	]);

	const Step = Schema.Struct({
		/** Time that passes before this search. */
		waitSeconds: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 700 })),
		exa: Outcome,
		parallel: Outcome,
	});

	const DEFAULT_COOLDOWN_SECONDS = 60;
	const MAX_COOLDOWN_SECONDS = 600;

	/** What the reference model says one search does. */
	const predict = (step: typeof Step.Type, nowSeconds: number, cooldownEnds: Map<SearchProviderName, number>) => {
		const called: Array<SearchProviderName> = [];
		let sawUnrecognized = false;
		for (const provider of PROVIDERS) {
			if ((cooldownEnds.get(provider) ?? 0) > nowSeconds) continue;
			called.push(provider);
			const outcome = step[provider];
			switch (outcome._tag) {
				case "Results":
					return { called, result: `served by ${provider}` };
				case "Unavailable":
					return { called, result: `${provider} failed: Unavailable` };
				case "RateLimited":
					cooldownEnds.set(
						provider,
						nowSeconds + Math.min(outcome.retryAfterSeconds ?? DEFAULT_COOLDOWN_SECONDS, MAX_COOLDOWN_SECONDS),
					);
					break;
				case "Unrecognized":
					sawUnrecognized = true;
					break;
			}
		}
		return { called, result: sawUnrecognized ? "failed: NoRecognizedResults" : "all rate limited" };
	};

	it.effect.prop(
		"never calls a cooling provider, and serves or fails exactly as the model predicts",
		[Arbitrary.array(Arbitrary.schema(Step), { minLength: 1, maxLength: 12 })],
		([steps]) =>
			Effect.gen(function* () {
				const script = yield* SearchBackendScript;
				const cooldownEnds = new Map<SearchProviderName, number>();
				let nowSeconds = 0;

				for (const step of steps) {
					yield* TestClock.adjust(Duration.seconds(step.waitSeconds));
					nowSeconds += step.waitSeconds;
					yield* script.clearCalls;
					for (const provider of PROVIDERS) {
						const outcome = step[provider];
						yield* script.answerWith(provider, outcome._tag === "Results" ? { _tag: "Results", results: someResults } : outcome);
					}
					const expected = predict(step, nowSeconds, cooldownEnds);

					const actual = yield* Effect.match(search, {
						onSuccess: (outcome) => `served by ${outcome.provider}`,
						onFailure: (error) =>
							error._tag === "SearchProvidersRateLimitedError"
								? "all rate limited"
								: error.reason === "NoRecognizedResults"
									? "failed: NoRecognizedResults"
									: `${error.provider} failed: ${error.reason}`,
					});

					assert.deepStrictEqual({ called: yield* script.calls, result: actual }, expected);
				}
			}).pipe(Effect.provide(searcherLayer(["exa", "parallel"]))),
	);
});
