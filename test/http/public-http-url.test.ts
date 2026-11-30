import { assert, describe, it } from "@effect/vitest";
import { Result, Schema } from "effect";

import {
	describePublicHttpUrlRejection,
	parsePublicHttpUrl,
	publicHttpUrlFromUrl,
	redactUrlCredentialsForDisplay,
} from "../../src/http/public-http-url.ts";
import { Credential, HostName, HttpScheme, PathSegments, PublicUrlText } from "../support/arbitraries.ts";

/** Flattens a parse result to text, so accepted URLs and rejection reasons compare as plain strings. */
const outcome = (result: Result.Result<string, string>): string =>
	Result.match(result, { onFailure: (reason) => `rejected: ${reason}`, onSuccess: (url) => url });

describe("parsePublicHttpUrl", () => {
	it("requires an explicit http:// or https:// prefix", () => {
		assert.strictEqual(outcome(parsePublicHttpUrl("https://example.com/path")), "https://example.com/path");
		assert.strictEqual(outcome(parsePublicHttpUrl("http:example.com")), "rejected: UnsupportedProtocol");
		assert.strictEqual(outcome(parsePublicHttpUrl("example.com")), "rejected: UnsupportedProtocol");
		assert.strictEqual(outcome(parsePublicHttpUrl("ftp://example.com/file")), "rejected: UnsupportedProtocol");
		assert.strictEqual(outcome(parsePublicHttpUrl("file:///etc/passwd")), "rejected: UnsupportedProtocol");
	});

	it("classifies blank, unparseable, and credentialed input", () => {
		assert.strictEqual(outcome(parsePublicHttpUrl("   ")), "rejected: Empty");
		assert.strictEqual(outcome(parsePublicHttpUrl("https://exa mple.com")), "rejected: Invalid");
		assert.strictEqual(outcome(parsePublicHttpUrl("https://user:pass@example.com/")), "rejected: CredentialsUnsupported");
		assert.strictEqual(outcome(parsePublicHttpUrl("https://token@example.com/")), "rejected: CredentialsUnsupported");
	});

	it("trims whitespace and normalizes the URL", () => {
		assert.strictEqual(outcome(parsePublicHttpUrl("  HTTPS://Example.COM  ")), "https://example.com/");
	});

	it.prop(
		"accepts every credential-free http(s) URL and returns it normalized",
		{ scheme: HttpScheme, host: HostName, path: PathSegments },
		({ scheme, host, path }) => {
			const parsed = parsePublicHttpUrl(`${scheme}://${host}/${path.join("/")}`);
			assert.isTrue(Result.isSuccess(parsed));
			if (Result.isFailure(parsed)) return;
			const url = new URL(parsed.success);
			assert.strictEqual(url.hostname, host);
			assert.strictEqual(url.username, "");
			assert.strictEqual(url.password, "");
			assert.include(["http:", "https:"], url.protocol);
		},
	);

	it.prop(
		"is idempotent: parsing a parsed URL returns it unchanged",
		[PublicUrlText],
		([urlText]) => {
			const once = parsePublicHttpUrl(urlText);
			assert.isTrue(Result.isSuccess(once));
			if (Result.isFailure(once)) return;
			assert.strictEqual(outcome(parsePublicHttpUrl(once.success)), once.success);
		},
	);

	it.prop(
		"rejects every URL that carries credentials, without echoing them",
		{ scheme: HttpScheme, host: HostName, user: Credential, password: Credential },
		({ scheme, host, user, password }) => {
			const parsed = parsePublicHttpUrl(`${scheme}://${user}:${password}@${host}/`);
			assert.strictEqual(outcome(parsed), "rejected: CredentialsUnsupported");
			if (Result.isSuccess(parsed)) return;
			assert.notInclude(describePublicHttpUrlRejection(parsed.failure), password);
		},
	);

	it.prop("never throws, whatever the input", [Schema.String], ([input]) => {
		const parsed = parsePublicHttpUrl(input);
		assert.isTrue(Result.isSuccess(parsed) || Result.isFailure(parsed));
	});
});

describe("publicHttpUrlFromUrl", () => {
	it("refuses redirect targets that leave HTTP or carry credentials", () => {
		assert.strictEqual(outcome(publicHttpUrlFromUrl(new URL("ftp://example.com/"))), "rejected: UnsupportedProtocol");
		assert.strictEqual(outcome(publicHttpUrlFromUrl(new URL("https://user:pass@example.com/"))), "rejected: CredentialsUnsupported");
		assert.strictEqual(outcome(publicHttpUrlFromUrl(new URL("https://example.com/a?b=c"))), "https://example.com/a?b=c");
	});
});

describe("redactUrlCredentialsForDisplay", () => {
	it("hides URLs with userinfo and leaves others readable", () => {
		assert.strictEqual(redactUrlCredentialsForDisplay("https://user:pass@example.com/path"), "<redacted>");
		assert.strictEqual(redactUrlCredentialsForDisplay("https://user@example.com/path"), "<redacted>");
		assert.strictEqual(redactUrlCredentialsForDisplay("https://user:pass@exa mple.com"), "<redacted>");
		assert.strictEqual(redactUrlCredentialsForDisplay("https://example.com/path"), "https://example.com/path");
		assert.strictEqual(redactUrlCredentialsForDisplay("not a url"), "not a url");
		assert.strictEqual(redactUrlCredentialsForDisplay(""), "");
	});

	it.prop(
		"never shows a password, for any credentialed URL",
		{ scheme: HttpScheme, host: HostName, user: Credential, password: Credential, path: PathSegments },
		({ scheme, host, user, password, path }) => {
			const shown = redactUrlCredentialsForDisplay(`${scheme}://${user}:${password}@${host}/${path.join("/")}`);
			assert.notInclude(shown, password);
			assert.notInclude(shown, user);
		},
	);
});
