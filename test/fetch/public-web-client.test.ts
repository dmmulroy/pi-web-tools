import { assert, describe, it } from "@effect/vitest";
import { Effect, Fiber, Layer, Option, Result, Schema } from "effect";
import { Headers } from "effect/http";
import { TestClock } from "effect/testing";

import { PublicWebClient } from "../../src/fetch/public-web-client.ts";
import { WebFetchSettings } from "../../src/fetch/web-fetch-settings.ts";
import { parsePublicHttpUrl } from "../../src/http/public-http-url.ts";
import { ByteChunks } from "../support/arbitraries.ts";
import { chunkedResponse, FakeWeb, type FakeWebResponder, redirectResponse, textResponse } from "../support/fake-web.ts";
import { publicWebClientTestLayer } from "../support/test-layers.ts";

const get = (url: string, accept = "text/plain") =>
	Effect.flatMap(PublicWebClient, (client) =>
		client.get({ url: Result.getOrThrow(parsePublicHttpUrl(url)), accept }),
	);

const requestedUrls = Effect.map(
	Effect.flatMap(FakeWeb, (web) => web.requests),
	(requests) => requests.map((request) => request.url),
);

const withWeb = (respond: FakeWebResponder) => Effect.provide(publicWebClientTestLayer(respond));

/** Answers by path; a path without a route is a 404. */
const routes =
	(table: Readonly<Record<string, () => Response>>): FakeWebResponder =>
	(request) =>
		(table[new URL(request.url).pathname] ?? (() => textResponse("not found", { status: 404 })))();

describe("PublicWebClient.get", () => {
	it.effect("returns the body, status, and headers of a successful response", () =>
		Effect.gen(function* () {
			const response = yield* get("https://example.com/page");

			assert.strictEqual(new TextDecoder().decode(response.body), "hello");
			assert.strictEqual(response.status, 200);
			assert.strictEqual(response.requestedUrl, "https://example.com/page");
			assert.strictEqual(response.finalUrl, "https://example.com/page");
			assert.deepStrictEqual(Headers.get(response.headers, "content-type"), Option.some("text/plain"));
		}).pipe(withWeb(() => textResponse("hello"))),
	);

	it.effect("sends a browser User-Agent, the caller's Accept, and no trace headers", () =>
		Effect.gen(function* () {
			yield* get("https://example.com/", "text/markdown;q=1.0").pipe(Effect.withSpan("caller"));

			const [request] = yield* Effect.flatMap(FakeWeb, (web) => web.requests);
			assert.match(request?.headers["user-agent"] ?? "", /^Mozilla\/5\.0 /);
			assert.strictEqual(request?.headers["accept"], "text/markdown;q=1.0");
			assert.strictEqual(request?.headers["accept-language"], "en-US,en;q=0.9");
			assert.strictEqual(request?.redirect, "manual");
			assert.doesNotHaveAnyKeys(request?.headers ?? {}, ["traceparent", "b3", "tracestate"]);
		}).pipe(withWeb(() => textResponse("ok"))),
	);

	it.effect("follows relative and cross-host redirects and reports the final URL", () =>
		Effect.gen(function* () {
			const response = yield* get("https://example.com/start");

			assert.strictEqual(response.finalUrl, "https://cdn.example.com/final");
			assert.strictEqual(new TextDecoder().decode(response.body), "arrived");
			assert.deepStrictEqual(yield* requestedUrls, [
				"https://example.com/start",
				"https://example.com/next",
				"https://cdn.example.com/final",
			]);
		}).pipe(
			withWeb(
				routes({
					"/start": () => redirectResponse("/next", 301),
					"/next": () => redirectResponse("https://cdn.example.com/final", 307),
					"/final": () => textResponse("arrived"),
				}),
			),
		),
	);

	it.effect("refuses a private address before sending anything", () =>
		Effect.gen(function* () {
			const error = yield* Effect.flip(get("http://127.0.0.1/admin"));

			assert.strictEqual(error._tag, "PublicWebAddressBlockedError");
			assert.deepStrictEqual(yield* requestedUrls, []);
		}).pipe(withWeb(() => textResponse("secret"))),
	);

	it.effect("refuses a redirect to a private address without requesting it", () =>
		Effect.gen(function* () {
			const error = yield* Effect.flip(get("https://example.com/start"));

			assert.strictEqual(error._tag, "PublicWebAddressBlockedError");
			assert.deepStrictEqual(yield* requestedUrls, ["https://example.com/start"]);
		}).pipe(
			withWeb(
				routes({
					"/start": () => redirectResponse("http://169.254.169.254/latest/meta-data/"),
					"/latest/meta-data/": () => textResponse("cloud credentials"),
				}),
			),
		),
	);

	it.effect("refuses a redirect to a host that resolves to a private address", () =>
		Effect.gen(function* () {
			const error = yield* Effect.flip(get("https://example.com/start"));

			assert.strictEqual(error._tag, "PublicWebAddressBlockedError");
			if (error._tag === "PublicWebAddressBlockedError") {
				assert.strictEqual(error.reason, "ResolvesToPrivateAddress");
			}
			assert.deepStrictEqual(yield* requestedUrls, ["https://example.com/start"]);
		}).pipe(withWeb(routes({ "/start": () => redirectResponse("https://internal.example.com/") }))),
	);

	it.effect("refuses a redirect that carries credentials, without requesting or echoing it", () =>
		Effect.gen(function* () {
			const error = yield* Effect.flip(get("https://example.com/start"));

			assert.strictEqual(error._tag, "PublicWebRequestError");
			if (error._tag === "PublicWebRequestError") {
				assert.strictEqual(error.reason, "RedirectCredentialsUnsupported");
			}
			assert.notInclude(error.message, "hunter2");
			assert.deepStrictEqual(yield* requestedUrls, ["https://example.com/start"]);
		}).pipe(withWeb(routes({ "/start": () => redirectResponse("https://admin:hunter2@example.com/private") }))),
	);

	it.effect("refuses a redirect that leaves HTTP", () =>
		Effect.gen(function* () {
			const error = yield* Effect.flip(get("https://example.com/start"));

			assert.strictEqual(error._tag === "PublicWebRequestError" && error.reason, "RedirectProtocolUnsupported");
			assert.include(error.message, "(ftp)");
		}).pipe(withWeb(routes({ "/start": () => redirectResponse("ftp://example.com/file") }))),
	);

	it.effect("reports a redirect without a Location header", () =>
		Effect.gen(function* () {
			const error = yield* Effect.flip(get("https://example.com/start"));

			assert.strictEqual(error._tag === "PublicWebRequestError" && error.reason, "RedirectLocationMissing");
		}).pipe(withWeb(routes({ "/start": () => new Response(null, { status: 302 }) }))),
	);

	it.effect("reports a redirect whose Location cannot be parsed", () =>
		Effect.gen(function* () {
			const error = yield* Effect.flip(get("https://example.com/start"));

			assert.strictEqual(error._tag === "PublicWebRequestError" && error.reason, "RedirectLocationInvalid");
		}).pipe(withWeb(routes({ "/start": () => redirectResponse("http://[not-an-address/") }))),
	);

	it.effect("stops after the configured number of redirects", () =>
		Effect.gen(function* () {
			const error = yield* Effect.flip(get("https://example.com/loop"));

			assert.strictEqual(error._tag === "PublicWebRequestError" && error.reason, "RedirectLimitExceeded");
			// The first request plus two followed redirects.
			assert.lengthOf(yield* requestedUrls, 3);
		}).pipe(
			withWeb(routes({ "/loop": () => redirectResponse("/loop") })),
			Effect.provide(Layer.succeed(WebFetchSettings, { ...WebFetchSettings.defaultValue(), maxRedirects: 2 })),
		),
	);

	it.effect("rejects non-2xx statuses with guidance, keeping the status", () =>
		Effect.gen(function* () {
			const error = yield* Effect.flip(get("https://example.com/missing"));

			assert.strictEqual(error._tag === "PublicWebRequestError" && error.reason, "StatusRejected");
			if (error._tag === "PublicWebRequestError") assert.deepStrictEqual(error.status, Option.some(404));
			assert.strictEqual(
				error.message,
				"Request failed (HTTP 404). This URL may be guessed or outdated. Do not guess variations; use websearch to find the correct URL.",
			);
		}).pipe(withWeb(routes({}))),
	);

	it.effect("retries a Cloudflare challenge once with the fallback User-Agent", () =>
		Effect.gen(function* () {
			const response = yield* get("https://example.com/");

			assert.strictEqual(new TextDecoder().decode(response.body), "ok");
			const userAgents = (yield* Effect.flatMap(FakeWeb, (web) => web.requests)).map(
				(request) => request.headers["user-agent"],
			);
			assert.lengthOf(userAgents, 2);
			assert.match(userAgents[0] ?? "", /^Mozilla/);
			assert.strictEqual(userAgents[1], "opencode");
		}).pipe(
			withWeb((request) =>
				request.headers["user-agent"] === "opencode"
					? textResponse("ok")
					: textResponse("challenge", { status: 403, headers: { "cf-mitigated": "challenge" } }),
			),
		),
	);

	it.effect("does not retry an ordinary 403", () =>
		Effect.gen(function* () {
			const error = yield* Effect.flip(get("https://example.com/"));

			assert.strictEqual(error._tag === "PublicWebRequestError" && error.reason, "StatusRejected");
			assert.lengthOf(yield* requestedUrls, 1);
		}).pipe(withWeb(() => textResponse("forbidden", { status: 403 }))),
	);

	it.effect("reports a transport failure with the platform error code and no request details", () =>
		Effect.gen(function* () {
			const error = yield* Effect.flip(get("https://example.com/?token=secret-token"));

			assert.strictEqual(error._tag === "PublicWebRequestError" && error.reason, "TransportFailed");
			assert.include(error.message, "(ECONNREFUSED)");
			assert.notInclude(error.message, "secret-token");
		}).pipe(
			withWeb(() => {
				throw new TypeError("fetch failed", {
					cause: Object.assign(new Error("connect ECONNREFUSED 93.184.216.34:443 ?token=secret-token"), {
						code: "ECONNREFUSED",
					}),
				});
			}),
		),
	);

	it.effect("refuses a body larger than the limit, by declared length or by size", () =>
		Effect.gen(function* () {
			const declared = yield* Effect.flip(get("https://example.com/declared"));
			const streamed = yield* Effect.flip(get("https://example.com/streamed"));

			assert.strictEqual(declared._tag === "PublicWebRequestError" && declared.reason, "ResponseTooLarge");
			assert.strictEqual(streamed._tag === "PublicWebRequestError" && streamed.reason, "ResponseTooLarge");
		}).pipe(
			withWeb(
				routes({
					"/declared": () => textResponse("", { headers: { "content-length": "100" } }),
					"/streamed": () => chunkedResponse([Uint8Array.of(1, 2, 3), Uint8Array.of(4, 5, 6)]),
				}),
			),
			Effect.provide(Layer.succeed(WebFetchSettings, { ...WebFetchSettings.defaultValue(), maxResponseBytes: 5 })),
		),
	);

	it.effect("aborts the request when the caller is interrupted", () =>
		Effect.gen(function* () {
			const fiber = yield* Effect.forkChild(get("https://example.com/slow"));
			// Lets the request reach the fake web before it is abandoned.
			yield* TestClock.adjust("1 millis");
			yield* Effect.yieldNow;
			const requests = yield* Effect.flatMap(FakeWeb, (web) => web.requests);
			assert.lengthOf(requests, 1);
			assert.isFalse(requests[0]?.signal.aborted);

			yield* Fiber.interrupt(fiber);

			assert.isTrue(requests[0]?.signal.aborted);
		}).pipe(withWeb(() => new Promise<Response>(() => {}))),
	);

	it.effect.prop(
		"returns exactly the bytes served, for any body within the limit",
		[ByteChunks],
		([chunks]) =>
			Effect.gen(function* () {
				const response = yield* get("https://example.com/bytes");
				assert.deepStrictEqual(
					[...response.body],
					chunks.flatMap((chunk) => [...chunk]),
				);
			}).pipe(withWeb(() => chunkedResponse(chunks))),
	);

	it.effect.prop(
		"never requests a URL beyond a redirect to a non-public address, wherever it occurs in the chain",
		{
			publicHops: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 4 })),
			target: Schema.Literals([
				"http://127.0.0.1/",
				"http://localhost/",
				"http://[::1]/",
				"http://10.0.0.1/",
				"https://internal.example.com/",
				"http://[::ffff:192.168.0.1]/",
			]),
		},
		({ publicHops, target }) =>
			Effect.gen(function* () {
				const error = yield* Effect.flip(get("https://example.com/hop/0"));

				assert.strictEqual(error._tag, "PublicWebAddressBlockedError");
				const urls = yield* requestedUrls;
				assert.lengthOf(urls, publicHops + 1);
				assert.isTrue(urls.every((url) => url.startsWith("https://example.com/hop/")));
			}).pipe(
				withWeb((request) => {
					const hop = Number(new URL(request.url).pathname.split("/").at(-1));
					return redirectResponse(hop < publicHops ? `/hop/${hop + 1}` : target);
				}),
			),
	);
});
