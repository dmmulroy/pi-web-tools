import type { SearchProviderName } from "../types.ts";
import type { HttpTextResponse } from "./exa.ts";
import type { SearchProviderError } from "./types.ts";

const HTTP_TOO_MANY_REQUESTS = 429;

/** Map an HTTP 429 response to a typed rate-limit error; returns undefined for any other status. */
export function rateLimitedErrorFromResponse(
	provider: SearchProviderName,
	response: HttpTextResponse,
	options: { readonly safeMessage?: string; readonly now?: number } = {},
): Extract<SearchProviderError, { _tag: "SearchProviderRateLimited" }> | undefined {
	if (response.status !== HTTP_TOO_MANY_REQUESTS) return undefined;
	const retryAfterMs = parseRetryAfterHeader(response.headers.get("retry-after"), options.now ?? Date.now());
	return {
		_tag: "SearchProviderRateLimited",
		provider,
		...(retryAfterMs === undefined ? {} : { retryAfterMs }),
		...(options.safeMessage === undefined ? {} : { safeMessage: options.safeMessage }),
	};
}

/** Parse a Retry-After header (delta-seconds or HTTP-date) into milliseconds from `now`. */
export function parseRetryAfterHeader(value: string | null | undefined, now: number): number | undefined {
	const trimmed = value?.trim();
	if (!trimmed) return undefined;

	if (/^\d+$/.test(trimmed)) {
		return Number.parseInt(trimmed, 10) * 1000;
	}

	// HTTP-dates always contain day/month names; this stops Date.parse treating "-5" as a year.
	if (!/[A-Za-z]/.test(trimmed)) return undefined;
	const date = Date.parse(trimmed);
	if (!Number.isFinite(date)) return undefined;
	return Math.max(0, date - now);
}
