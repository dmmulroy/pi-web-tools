import { Array as Arr, Config, Context, Data, Duration, Effect, Layer, Option, Redacted, Result } from "effect";

import { parsePublicHttpUrl } from "../http/public-http-url.ts";
import {
	SEARCH_PROVIDER_NAMES,
	type SearchDepth,
	type SearchProviderConfig,
	type SearchProviderName,
} from "./search-provider.ts";

/** Environment variable that selects the primary search provider: `exa` (default) or `parallel`. */
export const SEARCH_PROVIDER_ENVIRONMENT_VARIABLE = "PI_WEB_TOOLS_SEARCH_PROVIDER";

/** Environment variables that hold each provider's MCP endpoint URL. */
export const SEARCH_PROVIDER_ENDPOINT_ENVIRONMENT_VARIABLES = {
	exa: "PI_WEB_TOOLS_EXA_ENDPOINT",
	parallel: "PI_WEB_TOOLS_PARALLEL_ENDPOINT",
} as const satisfies Record<SearchProviderName, string>;

/** Environment variables that hold each provider's optional API key. */
export const SEARCH_PROVIDER_API_KEY_ENVIRONMENT_VARIABLES = {
	exa: "PI_WEB_TOOLS_EXA_API_KEY",
	parallel: "PI_WEB_TOOLS_PARALLEL_API_KEY",
} as const satisfies Record<SearchProviderName, string>;

/** Provider used when `PI_WEB_TOOLS_SEARCH_PROVIDER` is unset. */
const DEFAULT_SEARCH_PROVIDER: SearchProviderName = "exa";

/** Configuration and defaults that govern every `websearch` call. */
export interface IWebSearchSettings {
	/** Configured providers in priority order: the primary first, then rate-limit fallbacks. */
	readonly providers: Arr.NonEmptyReadonlyArray<SearchProviderConfig>;
	/** Time one call may take. */
	readonly timeout: Duration.Duration;
	/** Result count used when a call names none. */
	readonly defaultMaxResults: number;
	/** Depth used when a call names none. */
	readonly defaultDepth: SearchDepth;
}

/** Service that holds the `websearch` configuration read from the environment. */
export class WebSearchSettings extends Context.Service<WebSearchSettings, IWebSearchSettings>()(
	"pi-web-tools/WebSearchSettings",
) {}

/**
 * Classified reason the `websearch` configuration is unusable.
 *
 * **Details**
 *
 * `ProviderUnknown` means `PI_WEB_TOOLS_SEARCH_PROVIDER` names no supported provider.
 * `EndpointMissing` means the primary provider has no endpoint. `EndpointInvalid` means a
 * configured endpoint is not a public HTTP(S) URL. `Unreadable` means the configuration source
 * itself failed.
 */
export type WebSearchConfigurationFailureReason = "ProviderUnknown" | "EndpointMissing" | "EndpointInvalid" | "Unreadable";

/** Typed failure raised when `websearch` cannot run because of its configuration. */
export class WebSearchConfigurationError extends Data.TaggedError("WebSearchConfigurationError")<{
	/** Operation that failed. */
	readonly operation: "loadWebSearchSettings";
	/** Classified reason the configuration is unusable. */
	readonly reason: WebSearchConfigurationFailureReason;
	/** Environment variable to correct; none when the source itself failed. */
	readonly variable: Option.Option<string>;
	/** Searchable description that names the variable, never its value, and ends with what to do next. */
	readonly message: string;
}> {}

const configurationInvalid = (
	reason: Exclude<WebSearchConfigurationFailureReason, "Unreadable">,
	variable: string,
): WebSearchConfigurationError => {
	const next = "Set it in the environment Pi starts from, then restart Pi. Until then, use webfetch on known URLs.";
	switch (reason) {
		case "ProviderUnknown":
			return new WebSearchConfigurationError({
				operation: "loadWebSearchSettings",
				reason,
				variable: Option.some(variable),
				message: `Pi Web Tools configuration error: ${variable} must be one of ${SEARCH_PROVIDER_NAMES.join(", ")}. ${next}`,
			});
		case "EndpointMissing":
			return new WebSearchConfigurationError({
				operation: "loadWebSearchSettings",
				reason,
				variable: Option.some(variable),
				message: `Pi Web Tools configuration error: ${variable} is required for websearch. ${next}`,
			});
		case "EndpointInvalid":
			return new WebSearchConfigurationError({
				operation: "loadWebSearchSettings",
				reason,
				variable: Option.some(variable),
				message: `Pi Web Tools configuration error: ${variable} must be a public HTTP or HTTPS URL. ${next}`,
			});
	}
};

/** Reads an environment variable as trimmed text; unset and blank are both none. */
const optionalText = (variable: string) =>
	Config.option(Config.String(variable)).pipe(
		Config.map(Option.flatMap((value) => Option.liftPredicate(value.trim(), (trimmed) => trimmed !== ""))),
	);

const isSearchProviderName = (value: string): value is SearchProviderName =>
	SEARCH_PROVIDER_NAMES.some((name) => name === value);

const providerConfig = Effect.fnUntraced(function* (name: SearchProviderName, endpointText: string) {
	const variable = SEARCH_PROVIDER_ENDPOINT_ENVIRONMENT_VARIABLES[name];
	const endpoint = parsePublicHttpUrl(endpointText);
	if (Result.isFailure(endpoint)) return yield* configurationInvalid("EndpointInvalid", variable);
	const apiKey = yield* optionalText(SEARCH_PROVIDER_API_KEY_ENVIRONMENT_VARIABLES[name]);
	return { name, endpoint: endpoint.success, apiKey: Option.map(apiKey, Redacted.make) } satisfies SearchProviderConfig;
});

/**
 * Reads the `websearch` configuration from the current `ConfigProvider`, the environment by default.
 *
 * **Details**
 *
 * The provider named by `PI_WEB_TOOLS_SEARCH_PROVIDER` (Exa when unset) is primary and must
 * have an endpoint. Every other provider with an endpoint follows as a rate-limit fallback.
 * Blank variables count as unset.
 *
 * @returns The settings, or fails with `WebSearchConfigurationError`, whose message names the
 *   variable to fix and never repeats a configured value.
 */
export const loadWebSearchSettings = Effect.gen(function* () {
	const selected = yield* optionalText(SEARCH_PROVIDER_ENVIRONMENT_VARIABLE);
	const primary = Option.getOrElse(selected, () => DEFAULT_SEARCH_PROVIDER);
	if (!isSearchProviderName(primary)) {
		return yield* configurationInvalid("ProviderUnknown", SEARCH_PROVIDER_ENVIRONMENT_VARIABLE);
	}

	const primaryEndpoint = yield* optionalText(SEARCH_PROVIDER_ENDPOINT_ENVIRONMENT_VARIABLES[primary]);
	if (Option.isNone(primaryEndpoint)) {
		return yield* configurationInvalid("EndpointMissing", SEARCH_PROVIDER_ENDPOINT_ENVIRONMENT_VARIABLES[primary]);
	}

	const fallbacks: Array<SearchProviderConfig> = [];
	for (const name of SEARCH_PROVIDER_NAMES) {
		if (name === primary) continue;
		const endpoint = yield* optionalText(SEARCH_PROVIDER_ENDPOINT_ENVIRONMENT_VARIABLES[name]);
		if (Option.isSome(endpoint)) fallbacks.push(yield* providerConfig(name, endpoint.value));
	}

	return WebSearchSettings.of({
		providers: [yield* providerConfig(primary, primaryEndpoint.value), ...fallbacks],
		timeout: Duration.seconds(25),
		defaultMaxResults: 8,
		defaultDepth: "auto",
	});
}).pipe(
	Effect.catchTags({
		WebSearchConfigurationError: (error) => Effect.fail(error),
		ConfigError: () =>
			Effect.fail(
				new WebSearchConfigurationError({
					operation: "loadWebSearchSettings",
					reason: "Unreadable",
					variable: Option.none(),
					message:
						"Pi Web Tools configuration error: the websearch settings could not be read from the environment. Check the PI_WEB_TOOLS_* variables, then restart Pi.",
				}),
			),
	}),
);

/** Layer that provides the `websearch` settings read from the environment. */
export const webSearchSettingsLayer = Layer.effect(WebSearchSettings, loadWebSearchSettings);
