/** Search backends whose answers a test scripts, crossing the same `SearchBackend` interface as Exa and Parallel. */
import { Array as Arr, Context, Duration, Effect, Layer, Ref } from "effect";

import { SearchBackends } from "../../src/search/search-backends.ts";
import {
	type SearchBackend,
	searchProviderFailed,
	type SearchProviderName,
	type SearchResult,
} from "../../src/search/search-provider.ts";

/** What a scripted backend does when it is searched. */
export type ScriptedOutcome =
	| { readonly _tag: "Results"; readonly results: ReadonlyArray<SearchResult> }
	| { readonly _tag: "RateLimited"; readonly retryAfterSeconds?: number | undefined; readonly providerMessage?: string }
	| { readonly _tag: "Unrecognized"; readonly responseText?: string }
	| { readonly _tag: "Unavailable" };

/** Controls and observes the scripted backends. */
export class SearchBackendScript extends Context.Service<
	SearchBackendScript,
	{
		/** Sets what a backend answers from now on. */
		readonly answerWith: (provider: SearchProviderName, outcome: ScriptedOutcome) => Effect.Effect<void>;
		/** Backends searched so far, in call order. */
		readonly calls: Effect.Effect<ReadonlyArray<SearchProviderName>>;
		/** Forgets the recorded calls. */
		readonly clearCalls: Effect.Effect<void>;
	}
>()("pi-web-tools/test/SearchBackendScript") {}

/**
 * Layer that provides scripted `SearchBackends` and the `SearchBackendScript` that drives them.
 *
 * @param providers - Backends to configure, in priority order; each answers with no results
 *   until the script says otherwise.
 */
export const scriptedSearchBackendsLayer = (
	providers: Arr.NonEmptyReadonlyArray<SearchProviderName>,
): Layer.Layer<SearchBackends | SearchBackendScript> =>
	Layer.unwrap(
		Effect.gen(function* () {
			const outcomes = yield* Ref.make<ReadonlyMap<SearchProviderName, ScriptedOutcome>>(new Map());
			const calls = yield* Ref.make<ReadonlyArray<SearchProviderName>>([]);

			const backend = (name: SearchProviderName): SearchBackend => ({
				name,
				search: () =>
					Effect.gen(function* () {
						yield* Ref.update(calls, (made) => [...made, name]);
						const outcome = (yield* Ref.get(outcomes)).get(name) ?? { _tag: "Results", results: [] };
						switch (outcome._tag) {
							case "Results":
								return outcome.results;
							case "RateLimited":
								return yield* searchProviderFailed(name, "RateLimited", {
									status: 429,
									providerMessage: outcome.providerMessage,
									retryAfter:
										outcome.retryAfterSeconds === undefined ? undefined : Duration.seconds(outcome.retryAfterSeconds),
								});
							case "Unrecognized":
								return yield* searchProviderFailed(name, "NoRecognizedResults", { responseText: outcome.responseText });
							case "Unavailable":
								return yield* searchProviderFailed(name, "Unavailable");
						}
					}),
			});

			return Layer.merge(
				Layer.succeed(SearchBackends, Arr.map(providers, backend)),
				Layer.succeed(SearchBackendScript, {
					answerWith: (provider, outcome) => Ref.update(outcomes, (current) => new Map(current).set(provider, outcome)),
					calls: Ref.get(calls),
					clearCalls: Ref.set(calls, []),
				}),
			);
		}),
	);
