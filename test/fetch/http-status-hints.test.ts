import { assert, describe, it } from "@effect/vitest";
import { Option, Result, Schema } from "effect";

import { httpStatusHint } from "../../src/fetch/http-status-hints.ts";
import { parsePublicHttpUrl } from "../../src/http/public-http-url.ts";

const hint = (status: number, url: string): string =>
	Option.getOrElse(httpStatusHint(status, Result.getOrThrow(parsePublicHttpUrl(url))), () => "");

describe("httpStatusHint", () => {
	it("tells the model to search instead of guessing URLs after a 404", () => {
		assert.match(hint(404, "https://example.com/docs/x"), /Do not guess variations; use websearch/);
		assert.notMatch(hint(404, "https://example.com/docs/x"), /GitHub/);
	});

	it("adds branch and path guidance for missing GitHub files", () => {
		assert.match(hint(404, "https://raw.githubusercontent.com/o/r/main/x.ts"), /main vs master.*gh api/);
		assert.match(hint(410, "https://github.com/o/r/blob/main/x.ts"), /gh api/);
	});

	it("points GitHub API auth failures to gh api", () => {
		for (const status of [401, 403, 404]) {
			assert.match(hint(status, "https://api.github.com/repos/o/r"), /use `gh api`/);
		}
	});

	it("discourages blind retries after 401, 403, and 429", () => {
		assert.match(hint(401, "https://example.com/"), /Retrying will not help/);
		assert.match(hint(403, "https://www.npmjs.com/package/x"), /Retrying will not help/);
		assert.match(hint(429, "https://example.com/"), /Do not retry it immediately/);
	});

	it.prop(
		"has no hint for server errors, whatever the host",
		{
			status: Schema.Int.check(Schema.isBetween({ minimum: 500, maximum: 599 })),
			host: Schema.Literals(["example.com", "github.com", "api.github.com", "raw.githubusercontent.com"]),
		},
		({ status, host }) => {
			assert.strictEqual(hint(status, `https://${host}/x`), "");
		},
	);
});
