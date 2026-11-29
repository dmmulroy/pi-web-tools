import test from "node:test";
import assert from "node:assert/strict";
import { parseRetryAfterHeader, rateLimitedErrorFromResponse } from "../providers/rate-limit.ts";
import type { HttpTextResponse } from "../providers/exa.ts";

const NOW = Date.parse("2026-01-01T00:00:00Z");

function response(status: number, headers: Record<string, string> = {}): HttpTextResponse {
	return { status, statusText: "", headers: new Headers(headers), bodyText: "", bytes: 0 };
}

test("parseRetryAfterHeader parses delta-seconds", () => {
	assert.equal(parseRetryAfterHeader("30", NOW), 30_000);
	assert.equal(parseRetryAfterHeader(" 0 ", NOW), 0);
});

test("parseRetryAfterHeader parses HTTP dates relative to now and clamps past dates", () => {
	assert.equal(parseRetryAfterHeader("Thu, 01 Jan 2026 00:02:00 GMT", NOW), 120_000);
	assert.equal(parseRetryAfterHeader("Wed, 31 Dec 2025 00:00:00 GMT", NOW), 0);
});

test("parseRetryAfterHeader ignores missing and malformed values", () => {
	assert.equal(parseRetryAfterHeader(null, NOW), undefined);
	assert.equal(parseRetryAfterHeader("", NOW), undefined);
	assert.equal(parseRetryAfterHeader("-5", NOW), undefined);
	assert.equal(parseRetryAfterHeader("soon", NOW), undefined);
});

test("rateLimitedErrorFromResponse only maps HTTP 429", () => {
	assert.equal(rateLimitedErrorFromResponse("exa", response(500)), undefined);
	assert.deepEqual(rateLimitedErrorFromResponse("exa", response(429)), {
		_tag: "SearchProviderRateLimited",
		provider: "exa",
	});
	assert.deepEqual(
		rateLimitedErrorFromResponse("parallel", response(429, { "retry-after": "12" }), { safeMessage: "slow down" }),
		{ _tag: "SearchProviderRateLimited", provider: "parallel", retryAfterMs: 12_000, safeMessage: "slow down" },
	);
});
