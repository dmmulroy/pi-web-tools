import test from "node:test";
import assert from "node:assert/strict";
import { getHttpStatusHint } from "../http-status-hints.ts";
import { toWebFetchToolError } from "../webfetch.ts";
import { parsePublicHttpUrl, type PublicHttpUrl } from "../types.ts";

function url(input: string): PublicHttpUrl {
	const parsed = parsePublicHttpUrl(input);
	assert.equal(parsed._tag, "ok");
	return parsed.value;
}

test("404s tell the model to search instead of guessing URLs", () => {
	assert.match(getHttpStatusHint(404, url("https://example.com/docs/x")) ?? "", /Do not guess variations; use websearch/);
	assert.doesNotMatch(getHttpStatusHint(404, url("https://example.com/docs/x")) ?? "", /GitHub/);
});

test("GitHub 404s add branch and path guidance", () => {
	assert.match(getHttpStatusHint(404, url("https://raw.githubusercontent.com/o/r/main/x.ts")) ?? "", /main vs master.*gh api/);
	assert.match(getHttpStatusHint(410, url("https://github.com/o/r/blob/main/x.ts")) ?? "", /gh api/);
});

test("api.github.com auth failures point to gh api", () => {
	for (const status of [401, 403, 404]) {
		assert.match(getHttpStatusHint(status, url("https://api.github.com/repos/o/r")) ?? "", /use `gh api`/);
	}
});

test("403 and 429 discourage blind retries; other statuses get no hint", () => {
	assert.match(getHttpStatusHint(403, url("https://www.npmjs.com/package/x")) ?? "", /Retrying will not help/);
	assert.match(getHttpStatusHint(429, url("https://example.com/")) ?? "", /Do not retry it immediately/);
	assert.equal(getHttpStatusHint(500, url("https://example.com/")), undefined);
});

test("webfetch status errors include the hint and tidy empty status text", () => {
	const error = toWebFetchToolError({ _tag: "HttpStatusRejected", url: url("https://example.com/x"), status: 404, statusText: "" });
	assert.match(error.message, /^Request failed \(404\)\. This URL may be guessed/);
	const withText = toWebFetchToolError({ _tag: "HttpStatusRejected", url: url("https://example.com/x"), status: 500, statusText: "Internal Server Error" });
	assert.equal(withText.message, "Request failed (500 Internal Server Error)");
});
