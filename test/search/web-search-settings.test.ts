import { assert, describe, it } from "@effect/vitest";
import { Duration, Effect, Option, Redacted, Schema } from "effect";

import { loadWebSearchSettings } from "../../src/search/web-search-settings.ts";
import { Credential } from "../support/arbitraries.ts";
import { environmentLayer } from "../support/environment.ts";

const load = (variables: Readonly<Record<string, string>>) =>
	loadWebSearchSettings.pipe(Effect.provide(environmentLayer(variables)));

describe("loadWebSearchSettings", () => {
	it.effect("uses Exa by default, with the documented defaults", () =>
		Effect.gen(function* () {
			const settings = yield* load({ PI_WEB_TOOLS_EXA_ENDPOINT: " https://example.test/exa " });

			assert.deepStrictEqual(
				settings.providers.map((provider) => [provider.name, provider.endpoint, Option.isSome(provider.apiKey)]),
				[["exa", "https://example.test/exa", false]],
			);
			assert.deepStrictEqual(settings.timeout, Duration.seconds(25));
			assert.strictEqual(settings.defaultMaxResults, 8);
			assert.strictEqual(settings.defaultDepth, "auto");
		}),
	);

	it.effect("makes the selected provider primary and appends the other as a fallback", () =>
		Effect.gen(function* () {
			const settings = yield* load({
				PI_WEB_TOOLS_SEARCH_PROVIDER: "parallel",
				PI_WEB_TOOLS_PARALLEL_ENDPOINT: "https://example.test/parallel",
				PI_WEB_TOOLS_EXA_ENDPOINT: "https://example.test/exa",
			});

			assert.deepStrictEqual(
				settings.providers.map((provider) => provider.name),
				["parallel", "exa"],
			);
		}),
	);

	it.effect("requires the primary provider's endpoint even when a fallback is configured", () =>
		Effect.gen(function* () {
			const error = yield* Effect.flip(
				load({ PI_WEB_TOOLS_SEARCH_PROVIDER: "parallel", PI_WEB_TOOLS_EXA_ENDPOINT: "https://example.test/exa" }),
			);

			assert.strictEqual(error.reason, "EndpointMissing");
			assert.deepStrictEqual(error.variable, Option.some("PI_WEB_TOOLS_PARALLEL_ENDPOINT"));
			assert.match(error.message, /^Pi Web Tools configuration error: PI_WEB_TOOLS_PARALLEL_ENDPOINT is required for websearch\./);
		}),
	);

	it.effect("treats an unset or blank endpoint as missing", () =>
		Effect.gen(function* () {
			const unset = yield* Effect.flip(load({}));
			const blank = yield* Effect.flip(load({ PI_WEB_TOOLS_EXA_ENDPOINT: "   " }));

			assert.strictEqual(unset.reason, "EndpointMissing");
			assert.deepStrictEqual(unset.variable, Option.some("PI_WEB_TOOLS_EXA_ENDPOINT"));
			assert.strictEqual(blank.reason, "EndpointMissing");
		}),
	);

	it.effect("rejects an endpoint that is not a public HTTP(S) URL, naming the variable but not its value", () =>
		Effect.gen(function* () {
			const primary = yield* Effect.flip(load({ PI_WEB_TOOLS_EXA_ENDPOINT: "https://user:hunter2@example.test/exa" }));
			const fallback = yield* Effect.flip(
				load({ PI_WEB_TOOLS_EXA_ENDPOINT: "https://example.test/exa", PI_WEB_TOOLS_PARALLEL_ENDPOINT: "not-a-url" }),
			);

			assert.strictEqual(primary.reason, "EndpointInvalid");
			assert.notInclude(primary.message, "hunter2");
			assert.strictEqual(fallback.reason, "EndpointInvalid");
			assert.deepStrictEqual(fallback.variable, Option.some("PI_WEB_TOOLS_PARALLEL_ENDPOINT"));
			assert.notInclude(fallback.message, "not-a-url");
		}),
	);

	it.effect("rejects an unknown provider name instead of silently using the default", () =>
		Effect.gen(function* () {
			const error = yield* Effect.flip(
				load({ PI_WEB_TOOLS_SEARCH_PROVIDER: "exaa", PI_WEB_TOOLS_EXA_ENDPOINT: "https://example.test/exa" }),
			);

			assert.strictEqual(error.reason, "ProviderUnknown");
			assert.include(error.message, "PI_WEB_TOOLS_SEARCH_PROVIDER must be one of exa, parallel");
		}),
	);

	it.effect("ignores a blank API key", () =>
		Effect.gen(function* () {
			const settings = yield* load({ PI_WEB_TOOLS_EXA_ENDPOINT: "https://example.test/exa", PI_WEB_TOOLS_EXA_API_KEY: "   " });

			assert.deepStrictEqual(settings.providers[0].apiKey, Option.none());
		}),
	);

	it.effect.prop(
		"keeps an API key readable to the code that sends it and out of every rendering of the settings",
		{ apiKey: Credential, provider: Schema.Literals(["exa", "parallel"]) },
		({ apiKey, provider }) =>
			Effect.gen(function* () {
				const settings = yield* load({
					PI_WEB_TOOLS_SEARCH_PROVIDER: provider,
					[`PI_WEB_TOOLS_${provider.toUpperCase()}_ENDPOINT`]: "https://example.test/mcp",
					[`PI_WEB_TOOLS_${provider.toUpperCase()}_API_KEY`]: `  ${apiKey}  `,
				});

				assert.deepStrictEqual(Option.map(settings.providers[0].apiKey, Redacted.value), Option.some(apiKey));
				assert.notInclude(`${JSON.stringify(settings)}\n${String(settings.providers[0].apiKey)}`, apiKey);
			}),
	);
});
