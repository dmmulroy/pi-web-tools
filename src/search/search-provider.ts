import { Data, Duration, type Effect, Option, type Redacted, Schema } from "effect";

import { PublicHttpUrl } from "../http/public-http-url.ts";

/** Search backends this package can call. */
export const SEARCH_PROVIDER_NAMES = ["exa", "parallel"] as const;

/** A search backend this package can call. */
export type SearchProviderName = (typeof SEARCH_PROVIDER_NAMES)[number];

/** Search depths `websearch` accepts; `deep` is a compatibility alias that providers treat as `fast`. */
export const SEARCH_DEPTHS = ["auto", "fast", "deep"] as const;

/** A search depth `websearch` accepts. */
export type SearchDepth = (typeof SEARCH_DEPTHS)[number];

/** Schema for a search query: trimmed and not empty. */
export const SearchQuery = Schema.NonEmptyString.check(Schema.isTrimmed()).pipe(Schema.brand("SearchQuery"));

/** A trimmed, non-empty search query. */
export type SearchQuery = typeof SearchQuery.Type;

/**
 * Parses a search query from text received at a boundary.
 *
 * @param input - Raw query text; surrounding whitespace is removed.
 * @returns The query, or none when nothing is left after trimming.
 */
export const parseSearchQuery = (input: string): Option.Option<SearchQuery> => {
	const trimmed = input.trim();
	return trimmed === "" ? Option.none() : Option.some(SearchQuery.make(trimmed));
};

/**
 * Schema for one search result, in the shape every provider's results are normalized to.
 *
 * **Details**
 *
 * The encoded form, with absent fields omitted, is what `websearch` stores in its Pi result
 * details.
 */
export const SearchResult = Schema.Struct({
	/** Page title, or the URL when the provider gave no title. */
	title: Schema.String,
	/** Link to the result. */
	url: PublicHttpUrl,
	/** Short excerpt of the page. */
	snippet: Schema.OptionFromOptionalKey(Schema.String),
	/** Publication date as the provider wrote it, usually ISO 8601. */
	publishedAt: Schema.OptionFromOptionalKey(Schema.String),
	/** Site, author, or provider the result is attributed to. */
	source: Schema.OptionFromOptionalKey(Schema.String),
	/** Provider's relevance score, when it reports one. */
	score: Schema.OptionFromOptionalKey(Schema.Number),
});

/** One normalized search result. */
export type SearchResult = typeof SearchResult.Type;

/** One search to run. */
export interface SearchRequest {
	/** What to search for. */
	readonly query: SearchQuery;
	/** Most results to return. */
	readonly maxResults: number;
	/** How thorough the provider should be. */
	readonly depth: SearchDepth;
}

/** Where and how to reach one configured search provider. */
export interface SearchProviderConfig {
	/** Which provider this is. */
	readonly name: SearchProviderName;
	/** URL of the provider's MCP-compatible endpoint. */
	readonly endpoint: PublicHttpUrl;
	/** API key sent as `Authorization: Bearer`, which raises the provider's rate limits; none for anonymous use. */
	readonly apiKey: Option.Option<Redacted.Redacted<string>>;
}

/**
 * Classified reason a search provider returned no results.
 *
 * **Details**
 *
 * `Unavailable` means no response arrived. `StatusRejected` means the provider answered outside
 * 2xx without an explanation. `RateLimited` means it answered HTTP 429. `ResponseTooLarge` means
 * the response exceeded the size limit. `ProtocolInvalid` means the response is not a valid MCP
 * tool result. `ProviderReturnedError` means the provider reported an error of its own.
 * `NoRecognizedResults` means the response was valid but its results could not be read.
 */
export type SearchProviderFailureReason =
	| "Unavailable"
	| "StatusRejected"
	| "RateLimited"
	| "ResponseTooLarge"
	| "ProtocolInvalid"
	| "ProviderReturnedError"
	| "NoRecognizedResults";

/** Typed failure raised when one search provider returned no results. */
export class SearchProviderError extends Data.TaggedError("SearchProviderError")<{
	/** Operation that failed. */
	readonly operation: "searchProvider";
	/** Classified reason the provider returned no results. */
	readonly reason: SearchProviderFailureReason;
	/** Provider that failed. */
	readonly provider: SearchProviderName;
	/** HTTP status the provider answered with; none when it did not answer. */
	readonly status: Option.Option<number>;
	/** The provider's own explanation, such as how to lift a rate limit; none when it gave none. */
	readonly providerMessage: Option.Option<string>;
	/** How long the provider asked callers to wait, or the cooldown applied; `RateLimited` only. */
	readonly retryAfter: Option.Option<Duration.Duration>;
	/** Raw provider text behind `NoRecognizedResults`, kept so it can be saved for diagnosis. */
	readonly responseText: Option.Option<string>;
	/** Searchable description of the failure, ending with what to do next; safe to show the model. */
	readonly message: string;
	/** Underlying client or decoding error, when there is one. */
	readonly cause: Option.Option<unknown>;
}> {}

/** Typed failure raised when every configured search provider is cooling down after a rate limit. */
export class SearchProvidersRateLimitedError extends Data.TaggedError("SearchProvidersRateLimitedError")<{
	/** Operation that failed. */
	readonly operation: "searchWeb";
	/** Classified reason: no configured provider may be called yet. */
	readonly reason: "AllProvidersRateLimited";
	/** Every configured provider, in priority order. */
	readonly providers: ReadonlyArray<SearchProviderName>;
	/** Time until the first provider may be called again. */
	readonly retryAfter: Duration.Duration;
	/** Searchable description of the failure, ending with what to do next; safe to show the model. */
	readonly message: string;
}> {}

/** Tells the model not to spend calls retrying while providers cool down. */
const rateLimitGuidance = (retryAfter: Option.Option<Duration.Duration>): string => {
	const wait = Option.match(retryAfter, {
		onNone: () => "a minute",
		onSome: (duration) => `~${Math.max(1, Math.ceil(Duration.toSeconds(duration)))}s`,
	});
	return `Do not retry websearch for ${wait}; it will fail until then. Meanwhile use webfetch on known URLs or continue without search.`;
};

const megabytes = (bytes: number): number => Math.floor(bytes / (1024 * 1024));

/** Display names used when a provider is named in a message. */
const PROVIDER_LABELS: Record<SearchProviderName, string> = { exa: "Exa", parallel: "Parallel" };

/** What is known about one provider failure; fields that do not apply, or are unknown, are left out or `undefined`. */
export interface SearchProviderFailureContext {
	/** HTTP status the provider answered with. */
	readonly status?: number | undefined;
	/** The provider's own explanation. */
	readonly providerMessage?: string | undefined;
	/** Wait the provider asked for, or the cooldown applied. */
	readonly retryAfter?: Duration.Duration | undefined;
	/** Raw provider text to keep for diagnosis. */
	readonly responseText?: string | undefined;
	/** File the raw provider text was saved to; named in the `NoRecognizedResults` message. */
	readonly savedResponsePath?: string | undefined;
	/** Largest response accepted, in bytes; used by `ResponseTooLarge`. */
	readonly maxBytes?: number | undefined;
	/** Underlying error. */
	readonly cause?: unknown | undefined;
}

/**
 * Builds the error for one search provider failure, with a message for its classified reason.
 *
 * **Details**
 *
 * The provider's own explanation is included when it gave one, prefixed with the provider's
 * name and the HTTP status. API keys are never part of a message.
 *
 * @param provider - Provider that failed.
 * @param reason - Classified reason.
 * @param context - Whatever is known about the failure.
 */
export const searchProviderFailed = (
	provider: SearchProviderName,
	reason: SearchProviderFailureReason,
	context: SearchProviderFailureContext = {},
): SearchProviderError => {
	const status = Option.fromNullishOr(context.status);
	const providerMessage = Option.fromNullishOr(context.providerMessage);
	const retryAfter = Option.fromNullishOr(context.retryAfter);
	const label = PROVIDER_LABELS[provider];
	const explained = Option.map(
		providerMessage,
		// The provider's sentence gets this message's punctuation, not its own trailing period.
		(text) =>
			`${label}${Option.match(status, { onNone: () => "", onSome: (code) => ` (${code})` })}: ${text.replace(/[.\s]+$/, "")}`,
	);
	const message = ((): string => {
		switch (reason) {
			case "Unavailable":
				return `Search provider ${provider} could not be reached. Retry later, or use webfetch on known URLs.`;
			case "StatusRejected":
				return `Search request to ${provider} failed${Option.match(status, {
					onNone: () => "",
					onSome: (code) => ` (HTTP ${code})`,
				})}. Retry later, or use webfetch on known URLs.`;
			case "RateLimited":
				return `${Option.getOrElse(explained, () => `Search rate limited by ${provider}`)}. ${rateLimitGuidance(retryAfter)}`;
			case "ResponseTooLarge":
				return `Search response from ${provider} is too large${
					context.maxBytes === undefined ? "" : ` (exceeds ${megabytes(context.maxBytes)}MB limit)`
				}. Ask for fewer results.`;
			case "ProtocolInvalid":
				return `Search provider ${provider} returned an invalid response. Retry later, or use webfetch on known URLs.`;
			case "ProviderReturnedError":
				return `${Option.getOrElse(explained, () => `Search provider ${provider} returned an error`)}. Change the query or retry later.`;
			case "NoRecognizedResults":
				return `Search provider ${provider} returned an unrecognized response format. Retry with a different query, or use webfetch on known URLs.${
					context.savedResponsePath === undefined ? "" : ` Raw provider response saved to ${context.savedResponsePath}`
				}`;
		}
	})();
	return new SearchProviderError({
		operation: "searchProvider",
		reason,
		provider,
		status,
		providerMessage,
		retryAfter,
		responseText: Option.fromNullishOr(context.responseText),
		message,
		cause: Option.fromNullishOr(context.cause),
	});
};

/**
 * Builds the error for a search that could not run because every provider is cooling down.
 *
 * @param providers - Every configured provider, in priority order.
 * @param retryAfter - Time until the first provider may be called again.
 */
export const searchProvidersRateLimited = (
	providers: ReadonlyArray<SearchProviderName>,
	retryAfter: Duration.Duration,
): SearchProvidersRateLimitedError => {
	const subject =
		providers.length === 1
			? `Search provider ${providers[0]} is`
			: `All configured search providers (${providers.join(", ")}) are`;
	return new SearchProvidersRateLimitedError({
		operation: "searchWeb",
		reason: "AllProvidersRateLimited",
		providers,
		retryAfter,
		message: `${subject} rate limited. ${rateLimitGuidance(Option.some(retryAfter))}`,
	});
};

/** One configured search provider, ready to be called. */
export interface SearchBackend {
	/** Which provider this is; cooldowns are tracked under this name. */
	readonly name: SearchProviderName;
	/**
	 * Runs one search against this provider.
	 *
	 * @returns At most `maxResults` normalized results, or fails with `SearchProviderError`.
	 */
	readonly search: (request: SearchRequest) => Effect.Effect<ReadonlyArray<SearchResult>, SearchProviderError>;
}
