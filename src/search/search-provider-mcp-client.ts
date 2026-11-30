import { Clock, Context, Duration, Effect, Layer, Option, Redacted, Result, type Schema } from "effect";
import { FetchHttpClient, Headers, HttpBody, HttpClient } from "effect/http";

import { readBoundedResponseBody } from "../http/bounded-response-body.ts";
import { withPrivateHttpTelemetry } from "../http/private-http-telemetry.ts";
import { decodeTextBytes, parseContentType } from "../http/content-type.ts";
import { decodeMcpToolCallResponse, jsonRpcErrorMessage, mcpToolCallRequest } from "./mcp-tool-call.ts";
import { parseRetryAfter } from "./retry-after.ts";
import { type SearchProviderConfig, type SearchProviderError, searchProviderFailed } from "./search-provider.ts";

/** Largest search provider response accepted, in bytes. */
export const MAX_SEARCH_RESPONSE_BYTES = 1024 * 1024;

/**
 * `User-Agent` sent to search providers.
 *
 * **Details**
 *
 * Without it the runtime default leaks through: inside the Pi CLI global `fetch` is npm undici
 * (`User-Agent: undici`), which Parallel's free tier rejects with HTTP 429.
 */
export const SEARCH_USER_AGENT = "pi-web-tools (+https://github.com/dmmulroy/pi-web-tools)";

/** One MCP tool call to a search provider. */
export interface SearchProviderToolCall {
	/** Provider to call and how to authenticate. */
	readonly provider: SearchProviderConfig;
	/** Name of the search tool on the provider's MCP server. */
	readonly tool: string;
	/** Arguments the tool is called with. */
	readonly arguments: Readonly<Record<string, Schema.Json>>;
}

/** A provider's successful tool result, not yet interpreted as search results. */
export interface SearchProviderToolResult {
	/** Trimmed, non-empty text blocks of the result, in order. */
	readonly texts: ReadonlyArray<string>;
	/** The result's `structuredContent`, not yet checked against any shape. */
	readonly structuredContent: Option.Option<unknown>;
	/** The whole response body as text, kept for diagnosing unrecognized results. */
	readonly responseText: string;
}

/** Replaces every occurrence of the provider's API key in provider-supplied text. */
const withoutApiKey = (text: string, provider: SearchProviderConfig): string =>
	Option.match(provider.apiKey, {
		onNone: () => text,
		onSome: (apiKey) => text.replaceAll(Redacted.value(apiKey), "<redacted>"),
	});

/** Service interface of {@link SearchProviderMcpClient}. */
export interface ISearchProviderMcpClient {
	/**
	 * Calls a search provider's MCP tool with one HTTP POST and returns the tool's result.
	 *
	 * **Details**
	 *
	 * The API key, when configured, is sent as `Authorization: Bearer`. It never appears in an
	 * error or in the returned text, even when the provider echoes it. Responses larger than `MAX_SEARCH_RESPONSE_BYTES` are refused. Interrupting the
	 * effect aborts the request.
	 *
	 * @returns The tool result, or fails with `SearchProviderError`: `Unavailable` when no
	 *   response arrives, `RateLimited` on HTTP 429, `ProviderReturnedError` when the provider
	 *   explains a failure, `StatusRejected` for other non-2xx statuses, `ResponseTooLarge`, or
	 *   `ProtocolInvalid` when the body is not an MCP tool call response.
	 */
	readonly callTool: (call: SearchProviderToolCall) => Effect.Effect<SearchProviderToolResult, SearchProviderError>;
}

/** Service that speaks the MCP `tools/call` exchange with search providers. */
export class SearchProviderMcpClient extends Context.Service<SearchProviderMcpClient, ISearchProviderMcpClient>()(
	"pi-web-tools/SearchProviderMcpClient",
) {}

/**
 * Constructs the search provider client over the contextual `HttpClient`.
 *
 * @returns The client; constructing it never fails.
 */
export const makeSearchProviderMcpClient = Effect.gen(function* () {
	const http = (yield* HttpClient.HttpClient).pipe(HttpClient.withScope);

	return SearchProviderMcpClient.of({
		callTool: Effect.fn("SearchProviderMcpClient.callTool")(
			function* (call: SearchProviderToolCall) {
				const provider = call.provider.name;
				yield* Effect.annotateCurrentSpan({ "search.provider": provider, "search.tool": call.tool });

				const response = yield* http.post(call.provider.endpoint, {
					headers: {
						"user-agent": SEARCH_USER_AGENT,
						accept: "application/json, text/event-stream",
						...Option.match(call.provider.apiKey, {
							onNone: () => ({}),
							onSome: (apiKey) => ({ authorization: `Bearer ${Redacted.value(apiKey)}` }),
						}),
					},
					body: HttpBody.jsonUnsafe(mcpToolCallRequest(call.tool, call.arguments)),
				});
				const contentType = parseContentType(Headers.get(response.headers, "content-type"));
				const body = yield* readBoundedResponseBody(response, MAX_SEARCH_RESPONSE_BYTES);
				// A provider that echoes the request back must not get the API key into errors or saved files.
				const responseText = withoutApiKey(decodeTextBytes(body, contentType.charset).text, call.provider);
				yield* Effect.annotateCurrentSpan({
					"http.response.status_code": response.status,
					"http.response.body.size": body.byteLength,
				});

				if (response.status < 200 || response.status >= 300) {
					const providerMessage = Option.getOrUndefined(jsonRpcErrorMessage(responseText));
					if (response.status === 429) {
						const retryAfter = parseRetryAfter(
							Headers.get(response.headers, "retry-after"),
							yield* Clock.currentTimeMillis,
						);
						if (Option.isSome(retryAfter)) {
							yield* Effect.annotateCurrentSpan({ "search.retry_after_seconds": Duration.toSeconds(retryAfter.value) });
						}
						return yield* searchProviderFailed(provider, "RateLimited", {
							status: response.status,
							providerMessage,
							retryAfter: Option.getOrUndefined(retryAfter),
						});
					}
					return yield* searchProviderFailed(
						provider,
						providerMessage === undefined ? "StatusRejected" : "ProviderReturnedError",
						{ status: response.status, providerMessage },
					);
				}

				const outcome = decodeMcpToolCallResponse(responseText, contentType.contentType);
				if (Result.isFailure(outcome)) {
					yield* Effect.annotateCurrentSpan({ "search.protocol_failure": outcome.failure });
					return yield* searchProviderFailed(provider, "ProtocolInvalid", { status: response.status });
				}
				switch (outcome.success._tag) {
					case "RpcError":
						return yield* searchProviderFailed(provider, "ProviderReturnedError", {
							providerMessage: Option.getOrUndefined(outcome.success.message),
						});
					case "ToolError":
						return yield* searchProviderFailed(provider, "ProviderReturnedError");
					case "ToolResult":
						return {
							texts: outcome.success.texts,
							structuredContent: outcome.success.structuredContent,
							responseText,
						} satisfies SearchProviderToolResult;
				}
			},
			(effect, call) =>
				effect.pipe(
					Effect.catchTags({
						SearchProviderError: (error) => Effect.fail(error),
						ResponseBodyTooLargeError: (error) =>
							Effect.fail(searchProviderFailed(call.provider.name, "ResponseTooLarge", { maxBytes: error.maxBytes })),
						HttpClientError: (cause) =>
							Effect.fail(searchProviderFailed(call.provider.name, "Unavailable", { cause })),
					}),
					withPrivateHttpTelemetry,
					// Closing the scope aborts the connection, including a body that was refused.
					Effect.scoped,
				),
		),
	});
});

/** Layer that provides the search provider client without selecting an HTTP client. */
export const searchProviderMcpClientLayerWithoutDependencies = Layer.effect(
	SearchProviderMcpClient,
	makeSearchProviderMcpClient,
);

/** Layer that provides the search provider client over `fetch`. */
export const searchProviderMcpClientLayer = searchProviderMcpClientLayerWithoutDependencies.pipe(
	Layer.provide(FetchHttpClient.layer),
);
