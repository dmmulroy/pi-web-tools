import type { Result } from "../result.ts";
import type { NormalizedSearchResult, SearchDepth, SearchProviderName, SearchQuery } from "../types.ts";
export type { NormalizedSearchResult } from "../types.ts";

export interface SearchProviderRequest {
	readonly query: SearchQuery;
	readonly maxResults: number;
	readonly depth: SearchDepth;
}

/** Search results plus the provider that actually served them (which may differ from the one asked first). */
export interface SearchProviderSuccess {
	readonly provider: SearchProviderName;
	readonly results: readonly NormalizedSearchResult[];
}

export type SearchProviderError =
	| { readonly _tag: "SearchProviderUnavailable"; readonly provider: SearchProviderName; readonly cause: unknown }
	| { readonly _tag: "SearchProviderStatusRejected"; readonly provider: SearchProviderName; readonly status: number }
	| {
		readonly _tag: "SearchProviderRateLimited";
		readonly provider: SearchProviderName;
		readonly retryAfterMs?: number;
		readonly safeMessage?: string;
	}
	| {
		readonly _tag: "SearchProvidersRateLimited";
		readonly providers: readonly SearchProviderName[];
		/** Milliseconds until the first provider leaves cooldown. */
		readonly retryAfterMs: number;
	}
	| { readonly _tag: "SearchProviderResponseTooLarge"; readonly provider: SearchProviderName; readonly maxBytes: number }
	| { readonly _tag: "SearchProviderProtocolInvalid"; readonly provider: SearchProviderName; readonly reason: string }
	| { readonly _tag: "SearchProviderReturnedError"; readonly provider: SearchProviderName; readonly safeMessage: string }
	| {
		readonly _tag: "SearchProviderNoRecognizedResults";
		readonly provider: SearchProviderName;
		/** Raw provider text, kept so the adapter can save it for diagnosis. */
		readonly responseText?: string;
	}
	| { readonly _tag: "SearchProviderCancelled"; readonly provider: SearchProviderName; readonly cause?: unknown };

/** Anything that can answer a search: a single backend or a composition of backends. */
export interface SearchProvider {
	search(
		input: SearchProviderRequest,
		options?: { readonly signal?: AbortSignal },
	): Promise<Result<SearchProviderSuccess, SearchProviderError>>;
}

/** A single search backend with a stable identity (used for cooldown tracking). */
export interface NamedSearchProvider extends SearchProvider {
	readonly name: SearchProviderName;
}

export type SearchRequest = SearchProviderRequest;
