import test from "node:test";
import assert from "node:assert/strict";
import { ok, type Result } from "../result.ts";
import { Redacted } from "../redacted.ts";
import { parsePublicHttpUrl, parseSearchQuery } from "../types.ts";
import {
	ExaSearchProvider,
	type HttpClientError,
	type HttpJsonRequest,
	type HttpTextClient,
	type HttpTextResponse,
} from "../providers/exa.ts";

const LEGACY_PROVIDER_TEXT = [
	"Title: Example Domain",
	"URL: https://example.com/",
	"Text: Example Domain",
	"",
	"Documentation-safe example domain.",
].join("\n");

class RecordingHttpTextClient implements HttpTextClient {
	readonly requests: HttpJsonRequest[] = [];

	constructor(private readonly response: Result<HttpTextResponse, HttpClientError>) {}

	async postJson(
		request: HttpJsonRequest,
		_options?: { readonly signal?: AbortSignal },
	): Promise<Result<HttpTextResponse, HttpClientError>> {
		this.requests.push(request);
		return this.response;
	}
}

test("ExaSearchProvider sends fast when deep is requested", async () => {
	const http = new RecordingHttpTextClient(
		ok({
			status: 200,
			statusText: "OK",
			headers: new Headers({ "content-type": "application/json" }),
			bodyText: JSON.stringify({ result: { content: [{ type: "text", text: LEGACY_PROVIDER_TEXT }] } }),
			bytes: 123,
		}),
	);
	const endpoint = parsePublicHttpUrl("https://example.test/mcp");
	const query = parseSearchQuery("example");
	assert.equal(endpoint._tag, "ok");
	assert.equal(query._tag, "ok");

	const provider = new ExaSearchProvider(endpoint.value, http);
	const result = await provider.search({ query: query.value, maxResults: 5, depth: "deep" });

	assert.equal(result._tag, "ok");
	assert.equal(result.value.provider, "exa");
	assert.equal(result.value.results.length, 1);
	const requestBody = http.requests[0]?.body;
	assert.ok(isEncodedExaRequest(requestBody));
	assert.equal(requestBody.params.arguments.type, "fast");
});

test("ExaSearchProvider returns safe provider errors", async () => {
	const http = new RecordingHttpTextClient(
		ok({
			status: 200,
			statusText: "OK",
			headers: new Headers({ "content-type": "text/event-stream" }),
			bodyText: `event: message\ndata: ${JSON.stringify({ result: { isError: true, content: [{ type: "text", text: "raw provider details" }] } })}\n\n`,
			bytes: 123,
		}),
	);
	const endpoint = parsePublicHttpUrl("https://example.test/mcp");
	const query = parseSearchQuery("example");
	assert.equal(endpoint._tag, "ok");
	assert.equal(query._tag, "ok");

	const provider = new ExaSearchProvider(endpoint.value, http);
	const result = await provider.search({ query: query.value, maxResults: 5, depth: "fast" });

	assert.deepEqual(result, {
		_tag: "err",
		error: { _tag: "SearchProviderReturnedError", provider: "exa", safeMessage: "Search provider returned an error" },
	});
});

function isEncodedExaRequest(value: unknown): value is { readonly params: { readonly arguments: { readonly type: string } } } {
	return (
		typeof value === "object" &&
		value !== null &&
		"params" in value &&
		typeof value.params === "object" &&
		value.params !== null &&
		"arguments" in value.params &&
		typeof value.params.arguments === "object" &&
		value.params.arguments !== null &&
		"type" in value.params.arguments &&
		typeof value.params.arguments.type === "string"
	);
}

test("ExaSearchProvider maps HTTP 429 to a rate-limit error with Retry-After", async () => {
	const endpoint = parsePublicHttpUrl("https://example.test/mcp");
	const query = parseSearchQuery("example");
	assert.equal(endpoint._tag, "ok");
	assert.equal(query._tag, "ok");
	const http = new RecordingHttpTextClient(ok({
		status: 429,
		statusText: "Too Many Requests",
		headers: new Headers({ "retry-after": "20" }),
		bodyText: "",
		bytes: 0,
	}));

	const result = await new ExaSearchProvider(endpoint.value, http)
		.search({ query: query.value, maxResults: 5, depth: "auto" });

	assert.deepEqual(result, {
		_tag: "err",
		error: { _tag: "SearchProviderRateLimited", provider: "exa", retryAfterMs: 20_000 },
	});
});

test("ExaSearchProvider surfaces Exa's JSON-RPC message on HTTP 429", async () => {
	const endpoint = parsePublicHttpUrl("https://example.test/mcp");
	const query = parseSearchQuery("example");
	assert.equal(endpoint._tag, "ok");
	assert.equal(query._tag, "ok");
	const http = new RecordingHttpTextClient(ok({
		status: 429,
		statusText: "Too Many Requests",
		headers: new Headers({ "content-type": "application/json" }),
		bodyText: JSON.stringify({ jsonrpc: "2.0", error: { code: -32000, message: "You've hit Exa's free MCP rate limit." }, id: 1 }),
		bytes: 100,
	}));

	const result = await new ExaSearchProvider(endpoint.value, http)
		.search({ query: query.value, maxResults: 5, depth: "auto" });

	assert.deepEqual(result, {
		_tag: "err",
		error: { _tag: "SearchProviderRateLimited", provider: "exa", safeMessage: "Exa (429): You've hit Exa's free MCP rate limit." },
	});
});

test("ExaSearchProvider sends the API key as a bearer token only when configured", async () => {
	const endpoint = parsePublicHttpUrl("https://example.test/mcp");
	const query = parseSearchQuery("example");
	assert.equal(endpoint._tag, "ok");
	assert.equal(query._tag, "ok");
	const response = ok({
		status: 200,
		statusText: "OK",
		headers: new Headers({ "content-type": "application/json" }),
		bodyText: JSON.stringify({ jsonrpc: "2.0", id: 1, result: { content: [{ type: "text", text: LEGACY_PROVIDER_TEXT }] } }),
		bytes: 100,
	});
	const anonymous = new RecordingHttpTextClient(response);
	const authenticated = new RecordingHttpTextClient(response);

	await new ExaSearchProvider(endpoint.value, anonymous).search({ query: query.value, maxResults: 5, depth: "auto" });
	await new ExaSearchProvider(endpoint.value, authenticated, { apiKey: Redacted.make("secret-key") })
		.search({ query: query.value, maxResults: 5, depth: "auto" });

	assert.equal(anonymous.requests[0]?.headers["authorization"], undefined);
	assert.equal(authenticated.requests[0]?.headers["authorization"], "Bearer secret-key");
});

test("ExaSearchProvider keeps the raw text when no results are recognized", async () => {
	const endpoint = parsePublicHttpUrl("https://example.test/mcp");
	const query = parseSearchQuery("example");
	assert.equal(endpoint._tag, "ok");
	assert.equal(query._tag, "ok");
	const http = new RecordingHttpTextClient(ok({
		status: 200,
		statusText: "OK",
		headers: new Headers({ "content-type": "application/json" }),
		bodyText: JSON.stringify({ jsonrpc: "2.0", id: 1, result: { content: [{ type: "text", text: "Something unexpected" }] } }),
		bytes: 100,
	}));

	const result = await new ExaSearchProvider(endpoint.value, http)
		.search({ query: query.value, maxResults: 5, depth: "auto" });

	assert.deepEqual(result, {
		_tag: "err",
		error: { _tag: "SearchProviderNoRecognizedResults", provider: "exa", responseText: "Something unexpected" },
	});
});
