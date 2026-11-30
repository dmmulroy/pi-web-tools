import { assert, describe, it } from "@effect/vitest";
import { Duration, Option, Schema } from "effect";

import { parseRetryAfter } from "../../src/search/retry-after.ts";

const NOW = Date.parse("2026-01-01T00:00:00Z");

const waitMillis = (header: string | undefined, now = NOW): number | undefined =>
	Option.getOrUndefined(Option.map(parseRetryAfter(Option.fromNullishOr(header), now), Duration.toMillis));

describe("parseRetryAfter", () => {
	it("reads delta-seconds", () => {
		assert.strictEqual(waitMillis("30"), 30_000);
		assert.strictEqual(waitMillis(" 5 "), 5_000);
		assert.strictEqual(waitMillis("0"), 0);
	});

	it("reads an HTTP-date relative to now, and treats a past date as no wait", () => {
		assert.strictEqual(waitMillis("Thu, 01 Jan 2026 00:01:30 GMT"), 90_000);
		assert.strictEqual(waitMillis("Wed, 31 Dec 2025 23:59:00 GMT"), 0);
	});

	it("ignores missing and malformed values", () => {
		for (const header of [undefined, "", "  ", "soon", "-5", "1.5", "12:00"]) {
			assert.strictEqual(waitMillis(header), undefined, String(header));
		}
	});

	it.prop(
		"converts any whole number of seconds exactly",
		[Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 1_000_000 }))],
		([seconds]) => {
			assert.strictEqual(waitMillis(String(seconds)), seconds * 1_000);
		},
	);

	it.prop(
		"measures an HTTP-date from now and never returns a negative wait",
		[Schema.Int.check(Schema.isBetween({ minimum: -86_400, maximum: 86_400 }))],
		([offsetSeconds]) => {
			const header = new Date(NOW + offsetSeconds * 1_000).toUTCString();
			assert.strictEqual(waitMillis(header), Math.max(0, offsetSeconds * 1_000));
		},
	);

	it.prop("never returns a negative wait, whatever the header", [Schema.String], ([header]) => {
		assert.isAtLeast(waitMillis(header) ?? 0, 0);
	});
});
