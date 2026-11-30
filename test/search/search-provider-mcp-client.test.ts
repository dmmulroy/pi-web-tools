import { assert, describe, it } from "@effect/vitest";
import { Duration, Effect, Fiber, Option, Schema } from "effect";
import { TestClock } from "effect/testing";

import {
	MAX_SEARCH_RESPONSE_BYTES,
	SEARCH_USER_AGENT,
	SearchProviderMcpClient,
} from "../../src/search/search-provider-mcp-client.ts";
import { Credential } from "../support/arbitraries.ts";
import { FakeWeb, type FakeWebResponder, respondInSequence, textResponse } from "../support/fake-web.ts";
import { jsonResponse, mcpTextResult, providerConfig, sseResponse } from "../support/search-fixtures.ts";
import { searchProviderMcpClientTestLayer } from "../support/test-layers.ts";

const callTool = (apiKey?: string) =>
	Effect.flatMap(SearchProviderMcpClient, (client) =>
		client.callTool({ provider: providerConfig("exa", apiKey), tool: "web_search_exa", arguments: { query: "effect" } }),
	);

const withProvider = (respond: FakeWebResponder) => Effect.provide(searchProviderMcpClientTestLayer(respond));

const sentRequests = Effect.flatMap(FakeWeb, (web) => web.requests);

describe("SearchProviderMcpClient.callTool", () => {
	it.effect("posts a JSON-RPC tools/call with an explicit User-Agent and no trace headers", () =>
		Effect.gen(function* () {
			yield* callTool().pipe(Effect.withSpan("caller"));

			const [request] = yield* sentRequests;
			assert.strictEqual(request?.method, "POST");
			assert.strictEqual(request?.url, "https://mcp.exa.example/mcp");
			assert.strictEqual(request?.headers["user-agent"], SEARCH_USER_AGENT);
			assert.strictEqual(request?.headers["accept"], "application/json, text/event-stream");
			assert.strictEqual(request?.headers["content-type"], "application/json");
			assert.doesNotHaveAnyKeys(request?.headers ?? {}, ["authorization", "traceparent", "b3"]);
			assert.deepStrictEqual(JSON.parse(request?.body ?? ""), {
				jsonrpc: "2.0",
				id: 1,
				method: "tools/call",
				params: { name: "web_search_exa", arguments: { query: "effect" } },
			});
		}).pipe(withProvider(() => jsonResponse(mcpTextResult(["ok"])))),
	);

	it.effect("sends the API key as a bearer token when one is configured", () =>
		Effect.gen(function* () {
			yield* callTool("secret-key");

			const [request] = yield* sentRequests;
			assert.strictEqual(request?.headers["authorization"], "Bearer secret-key");
		}).pipe(withProvider(() => jsonResponse(mcpTextResult(["ok"])))),
	);

	it.effect("returns the tool result of JSON and event-stream responses alike", () =>
		Effect.gen(function* () {
			const first = yield* callTool();
			const second = yield* callTool();

			assert.deepStrictEqual(first.texts, ["found it"]);
			assert.deepStrictEqual(second.texts, ["found it"]);
			assert.deepStrictEqual(first.structuredContent, Option.some({ results: [] }));
			assert.include(second.responseText, "event: message");
		}).pipe(
			withProvider(
				respondInSequence(
					() => jsonResponse(mcpTextResult(["found it"], { structuredContent: { results: [] } })),
					() => sseResponse(mcpTextResult(["found it"], { structuredContent: { results: [] } })),
				),
			),
		),
	);

	it.effect("maps HTTP 429 to RateLimited with the provider's Retry-After and explanation", () =>
		Effect.gen(function* () {
			const error = yield* Effect.flip(callTool());

			assert.strictEqual(error.reason, "RateLimited");
			assert.deepStrictEqual(error.status, Option.some(429));
			assert.deepStrictEqual(Option.map(error.retryAfter, Duration.toSeconds), Option.some(30));
			assert.deepStrictEqual(error.providerMessage, Option.some("Rate limit exceeded. Add an API key."));
			assert.strictEqual(
				error.message,
				"Exa (429): Rate limit exceeded. Add an API key. Do not retry websearch for ~30s; it will fail until then. Meanwhile use webfetch on known URLs or continue without search.",
			);
		}).pipe(
			withProvider(() =>
				jsonResponse(
					{ jsonrpc: "2.0", error: { code: -32000, message: "Rate limit exceeded. Add an API key." } },
					{ status: 429, headers: { "retry-after": "30" } },
				),
			),
		),
	);

	it.effect("maps a bare HTTP 429 to RateLimited without a wait", () =>
		Effect.gen(function* () {
			const error = yield* Effect.flip(callTool());

			assert.strictEqual(error.reason, "RateLimited");
			assert.deepStrictEqual(error.retryAfter, Option.none());
			assert.match(error.message, /^Search rate limited by exa\. Do not retry websearch for a minute;/);
		}).pipe(withProvider(() => textResponse("Too Many Requests", { status: 429 }))),
	);

	it.effect("measures an HTTP-date Retry-After from the current time", () =>
		Effect.gen(function* () {
			yield* TestClock.setTime(Date.parse("2026-01-01T00:00:00Z"));

			const error = yield* Effect.flip(callTool());

			assert.deepStrictEqual(Option.map(error.retryAfter, Duration.toSeconds), Option.some(90));
		}).pipe(
			withProvider(() =>
				textResponse("slow down", { status: 429, headers: { "retry-after": "Thu, 01 Jan 2026 00:01:30 GMT" } }),
			),
		),
	);

	it.effect("surfaces the provider's explanation for other failed statuses", () =>
		Effect.gen(function* () {
			const error = yield* Effect.flip(callTool());

			assert.strictEqual(error.reason, "ProviderReturnedError");
			assert.strictEqual(error.message, "Exa (402): Payment required for this plan. Change the query or retry later.");
		}).pipe(
			withProvider(() => jsonResponse({ error: { message: "Payment required for this plan." } }, { status: 402 })),
		),
	);

	it.effect("reports an unexplained failed status as StatusRejected", () =>
		Effect.gen(function* () {
			const error = yield* Effect.flip(callTool());

			assert.strictEqual(error.reason, "StatusRejected");
			assert.deepStrictEqual(error.status, Option.some(503));
			assert.include(error.message, "(HTTP 503)");
		}).pipe(withProvider(() => textResponse("<html>Service Unavailable</html>", { status: 503 }))),
	);

	it.effect("reports JSON-RPC errors and failed tools in a 200 response as ProviderReturnedError", () =>
		Effect.gen(function* () {
			const rpcError = yield* Effect.flip(callTool());
			const toolError = yield* Effect.flip(callTool());

			assert.strictEqual(rpcError.reason, "ProviderReturnedError");
			assert.strictEqual(rpcError.message, "Exa: Invalid API key. Change the query or retry later.");
			assert.strictEqual(toolError.reason, "ProviderReturnedError");
			assert.strictEqual(toolError.message, "Search provider exa returned an error. Change the query or retry later.");
		}).pipe(
			withProvider(
				respondInSequence(
					() => jsonResponse({ jsonrpc: "2.0", id: 1, error: { code: -32001, message: "Invalid API key" } }),
					() => sseResponse(mcpTextResult(["MCP error -32602: Invalid enum value"], { isError: true })),
				),
			),
		),
	);

	it.effect("reports a body that is not an MCP response as ProtocolInvalid", () =>
		Effect.gen(function* () {
			const error = yield* Effect.flip(callTool());

			assert.strictEqual(error.reason, "ProtocolInvalid");
		}).pipe(withProvider(() => textResponse("<html>captive portal</html>", { headers: { "content-type": "text/html" } }))),
	);

	it.effect("reports a transport failure as Unavailable", () =>
		Effect.gen(function* () {
			const error = yield* Effect.flip(callTool());

			assert.strictEqual(error.reason, "Unavailable");
			assert.deepStrictEqual(error.status, Option.none());
		}).pipe(
			withProvider(() => {
				throw new TypeError("fetch failed");
			}),
		),
	);

	it.effect("refuses a response larger than the limit", () =>
		Effect.gen(function* () {
			const error = yield* Effect.flip(callTool());

			assert.strictEqual(error.reason, "ResponseTooLarge");
			assert.include(error.message, "1MB limit");
		}).pipe(withProvider(() => textResponse("x".repeat(MAX_SEARCH_RESPONSE_BYTES + 1)))),
	);

	it.effect("aborts the request when the caller is interrupted", () =>
		Effect.gen(function* () {
			const fiber = yield* Effect.forkChild(callTool());
			yield* TestClock.adjust("1 millis");
			yield* Effect.yieldNow;
			const [request] = yield* sentRequests;
			assert.isFalse(request?.signal.aborted);

			yield* Fiber.interrupt(fiber);

			assert.isTrue(request?.signal.aborted);
		}).pipe(withProvider(() => new Promise<Response>(() => {}))),
	);

	it.effect("removes an echoed API key from the text it returns", () =>
		Effect.gen(function* () {
			const result = yield* callTool("secret-key");

			assert.deepStrictEqual(result.texts, ["You sent Bearer <redacted>"]);
			assert.notInclude(result.responseText, "secret-key");
		}).pipe(withProvider((request) => jsonResponse(mcpTextResult([`You sent ${request.headers["authorization"]}`])))),
	);

	it.effect.prop(
		"never puts the API key in an error, however the provider fails and even when it echoes the key",
		{
			apiKey: Credential,
			failure: Schema.Literals(["transport", "status-400", "status-401", "status-429", "status-503", "not-mcp", "tool-error"]),
			echoKeyIn: Schema.Literals(["nowhere", "plain-body", "rpc-error-message"]),
		},
		({ apiKey, failure, echoKeyIn }) =>
			Effect.gen(function* () {
				const error = yield* Effect.flip(callTool(apiKey));

				assert.notInclude(`${error.message}\n${String(error)}\n${JSON.stringify(error)}`, apiKey);
			}).pipe(
				withProvider((request) => {
					if (failure === "transport") throw new TypeError("fetch failed");
					const authorization = request.headers["authorization"] ?? "";
					const body =
						echoKeyIn === "rpc-error-message"
							? JSON.stringify({ error: { message: `Rejected credentials: ${authorization}` } })
							: failure === "tool-error"
								? JSON.stringify(mcpTextResult([echoKeyIn === "plain-body" ? authorization : "failed"], { isError: true }))
								: echoKeyIn === "plain-body"
									? `Unrecognized request with ${authorization}`
									: "unavailable";
					const status = failure.startsWith("status-") ? Number(failure.slice("status-".length)) : 200;
					return textResponse(body, { status });
				}),
			),
	);
});
