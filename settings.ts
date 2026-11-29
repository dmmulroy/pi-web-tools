import { Redacted } from "./redacted.ts";
import {
	parsePublicHttpUrl,
	type PublicHttpUrl,
	type SearchDepth,
	type SearchProviderConfig,
	type SearchProviderName,
	type WebFetchFormat,
	type WebToolsSettings,
} from "./types.ts";

export const WEB_FETCH_FORMATS = ["markdown", "text", "html"] as const satisfies readonly WebFetchFormat[];
export const SEARCH_DEPTHS = ["auto", "fast", "deep"] as const satisfies readonly SearchDepth[];
export const SEARCH_PROVIDERS = ["exa", "parallel"] as const satisfies readonly SearchProviderName[];

export const FETCH_TIMEOUT_SECONDS = {
	default: 30,
	min: 1,
	max: 120,
} as const;

export const SEARCH_TIMEOUT_SECONDS = {
	default: 25,
	min: 1,
	max: 120,
} as const;

export const SEARCH_MAX_RESULTS = {
	default: 8,
	min: 1,
	max: 20,
} as const;

export const FETCH_MAX_RESPONSE_BYTES = 5 * 1024 * 1024;
export const FETCH_MAX_REDIRECTS = 5;

export type ToolInputParseError =
	| { readonly _tag: "InvalidToolInput"; readonly message: string }
	| { readonly _tag: "InvalidToolField"; readonly field: string; readonly message: string }
	| { readonly _tag: "UnknownToolField"; readonly field: string };

const DEFAULTS = {
	fetchDefaultFormat: "markdown",
	fetchTimeoutSeconds: FETCH_TIMEOUT_SECONDS.default,
	fetchMaxResponseBytes: FETCH_MAX_RESPONSE_BYTES,
	fetchBlockPrivateHosts: true,
	fetchMaxRedirects: FETCH_MAX_REDIRECTS,
	fetchFallbackUserAgent: "opencode",
	searchProvider: "exa",
	searchTimeoutSeconds: SEARCH_TIMEOUT_SECONDS.default,
	searchDefaultMaxResults: SEARCH_MAX_RESULTS.default,
	searchDefaultDepth: "auto",
} as const;

/** Clamp a finite number to an inclusive integer range. */
export function clampInteger(
	value: number,
	bounds: { readonly min: number; readonly max: number; readonly fallback: number },
): number {
	if (!Number.isFinite(value)) {
		return bounds.fallback;
	}

	return Math.max(bounds.min, Math.min(bounds.max, Math.round(value)));
}

export function parseOnOff(value: string | undefined, fallback: boolean): boolean {
	if (!value) return fallback;
	const normalized = value.trim().toLowerCase();
	if (normalized === "on") return true;
	if (normalized === "off") return false;
	return fallback;
}

export function parseIntegerSetting(
	value: string | undefined,
	fallback: number,
	options: { min?: number; max?: number } = {},
): number {
	const parsed = Number.parseInt(value?.trim() ?? "", 10);
	if (!Number.isFinite(parsed)) return fallback;
	if (options.min !== undefined && parsed < options.min) return fallback;
	if (options.max !== undefined && parsed > options.max) return fallback;
	return parsed;
}

export function parseEnumSetting<T extends string>(
	value: string | undefined,
	allowed: readonly T[],
	fallback: T,
): T {
	if (!value) return fallback;
	const normalized = value.trim() as T;
	return allowed.includes(normalized) ? normalized : fallback;
}

export const EXA_ENDPOINT_ENVIRONMENT_VARIABLE = "PI_WEB_TOOLS_EXA_ENDPOINT";
export const SEARCH_PROVIDER_ENVIRONMENT_VARIABLE = "PI_WEB_TOOLS_SEARCH_PROVIDER";
export const PARALLEL_ENDPOINT_ENVIRONMENT_VARIABLE = "PI_WEB_TOOLS_PARALLEL_ENDPOINT";
export const EXA_API_KEY_ENVIRONMENT_VARIABLE = "PI_WEB_TOOLS_EXA_API_KEY";
export const PARALLEL_API_KEY_ENVIRONMENT_VARIABLE = "PI_WEB_TOOLS_PARALLEL_API_KEY";

/** Return web fetch settings that do not depend on search provider configuration. */
export function getWebFetchSettings(): WebToolsSettings["fetch"] {
	return {
		defaultFormat: DEFAULTS.fetchDefaultFormat,
		timeoutSeconds: DEFAULTS.fetchTimeoutSeconds,
		maxResponseBytes: DEFAULTS.fetchMaxResponseBytes,
		blockPrivateHosts: DEFAULTS.fetchBlockPrivateHosts,
		maxRedirects: DEFAULTS.fetchMaxRedirects,
		fallbackUserAgent: DEFAULTS.fetchFallbackUserAgent,
	};
}

const SEARCH_PROVIDER_ENDPOINT_ENVIRONMENT_VARIABLES = {
	exa: EXA_ENDPOINT_ENVIRONMENT_VARIABLE,
	parallel: PARALLEL_ENDPOINT_ENVIRONMENT_VARIABLE,
} as const satisfies Record<SearchProviderName, string>;

const SEARCH_PROVIDER_API_KEY_ENVIRONMENT_VARIABLES = {
	exa: EXA_API_KEY_ENVIRONMENT_VARIABLE,
	parallel: PARALLEL_API_KEY_ENVIRONMENT_VARIABLE,
} as const satisfies Record<SearchProviderName, string>;

/**
 * Parse search provider settings from the process environment. The provider selected by
 * PI_WEB_TOOLS_SEARCH_PROVIDER is primary and must have an endpoint; every other provider
 * with a configured endpoint is appended as a rate-limit fallback.
 */
export function getWebSearchSettings(
	environment: Readonly<Record<string, string | undefined>> = process.env,
): WebToolsSettings["search"] {
	const primary = parseEnumSetting(
		environment[SEARCH_PROVIDER_ENVIRONMENT_VARIABLE],
		SEARCH_PROVIDERS,
		DEFAULTS.searchProvider,
	);
	const primaryEndpointVariable = SEARCH_PROVIDER_ENDPOINT_ENVIRONMENT_VARIABLES[primary];
	if (!environment[primaryEndpointVariable]?.trim()) {
		throw new Error(`Pi Web Tools configuration error: ${primaryEndpointVariable} is required for websearch`);
	}

	const fallbacks = SEARCH_PROVIDERS
		.filter((name) => name !== primary && environment[SEARCH_PROVIDER_ENDPOINT_ENVIRONMENT_VARIABLES[name]]?.trim())
		.map((name) => parseSearchProviderConfig(name, environment));

	return {
		enabled: true,
		providers: [parseSearchProviderConfig(primary, environment), ...fallbacks],
		timeoutSeconds: DEFAULTS.searchTimeoutSeconds,
		defaultMaxResults: DEFAULTS.searchDefaultMaxResults,
		defaultDepth: DEFAULTS.searchDefaultDepth,
	};
}

function parseSearchProviderConfig(
	name: SearchProviderName,
	environment: Readonly<Record<string, string | undefined>>,
): SearchProviderConfig {
	const environmentVariable = SEARCH_PROVIDER_ENDPOINT_ENVIRONMENT_VARIABLES[name];
	const endpoint = parseSearchEndpoint(environment[environmentVariable] ?? "", environmentVariable);
	const apiKey = environment[SEARCH_PROVIDER_API_KEY_ENVIRONMENT_VARIABLES[name]]?.trim();
	return apiKey ? { name, endpoint, apiKey: Redacted.make(apiKey) } : { name, endpoint };
}

function parseSearchEndpoint(input: string, environmentVariable: string): PublicHttpUrl {
	const parsed = parsePublicHttpUrl(input);
	if (parsed._tag === "err") {
		throw new Error(
			`Pi Web Tools configuration error: ${environmentVariable} must be a public HTTP or HTTPS URL`,
		);
	}
	return parsed.value;
}
