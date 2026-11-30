/** Provider response fixtures and builders shared by the search tests. */
import { Option, Redacted, Result } from "effect";

import { parsePublicHttpUrl } from "../../src/http/public-http-url.ts";
import {
	parseSearchQuery,
	type SearchProviderConfig,
	type SearchProviderName,
	type SearchRequest,
	type SearchResult,
} from "../../src/search/search-provider.ts";

/** Parses a URL the test wrote itself. */
export const url = (text: string) => Result.getOrThrow(parsePublicHttpUrl(text));

/** A search request with defaults a test can override. */
export const searchRequest = (overrides: Partial<Omit<SearchRequest, "query">> & { readonly query?: string } = {}): SearchRequest => ({
	maxResults: overrides.maxResults ?? 8,
	depth: overrides.depth ?? "auto",
	query: Option.getOrThrow(parseSearchQuery(overrides.query ?? "effect typescript")),
});

/** Endpoints the fake web serves each provider at. */
export const PROVIDER_ENDPOINTS = {
	exa: "https://mcp.exa.example/mcp",
	parallel: "https://search.parallel.example/mcp",
} as const satisfies Record<SearchProviderName, string>;

/** A provider configuration pointing at the fake web. */
export const providerConfig = (name: SearchProviderName, apiKey?: string): SearchProviderConfig => ({
	name,
	endpoint: url(PROVIDER_ENDPOINTS[name]),
	apiKey: Option.map(Option.fromNullishOr(apiKey), Redacted.make),
});

/** A normalized result with only the required fields set. */
export const searchResult = (title: string, link: string, fields: Partial<Omit<SearchResult, "title" | "url">> = {}): SearchResult => ({
	title,
	url: url(link),
	snippet: fields.snippet ?? Option.none(),
	publishedAt: fields.publishedAt ?? Option.none(),
	source: fields.source ?? Option.none(),
	score: fields.score ?? Option.none(),
});

/** Exa's labeled-text result format, as its MCP tool returned it in 2026. */
export const EXA_RESULTS_TEXT = [
	"Search Time: 1234.5ms",
	"",
	"Title: Cloudflare Testing - Hono",
	"URL: https://hono.dev/examples/cloudflare-vitest",
	"Published: N/A",
	"Author: N/A",
	"Highlights:",
	"Cloudflare Testing - Hono",
	"",
	"Use env from cloudflare:test with app.request().",
	"",
	"---",
	"",
	"Title: Test APIs · Cloudflare Workers docs",
	"URL: https://developers.cloudflare.com/workers/testing/vitest-integration/test-apis/",
	"Published: 2026-03-18T20:14:02.561Z",
	"Author: N/A",
	"Highlights:",
	"Test APIs · Cloudflare Workers docs",
	"",
	"fetchMock.disableNetConnect()",
].join("\n");

/** A JSON-RPC response whose tool result holds the given text blocks. */
export const mcpTextResult = (texts: ReadonlyArray<string>, extra: Record<string, unknown> = {}): unknown => ({
	jsonrpc: "2.0",
	id: 1,
	result: { content: texts.map((text) => ({ type: "text", text })), ...extra },
});

/** An HTTP response carrying a JSON body. */
export const jsonResponse = (body: unknown, init: { readonly status?: number; readonly headers?: Record<string, string> } = {}): Response =>
	new Response(JSON.stringify(body), {
		status: init.status ?? 200,
		headers: { "content-type": "application/json", ...init.headers },
	});

/** An HTTP response carrying one server-sent event with a JSON payload. */
export const sseResponse = (message: unknown): Response =>
	new Response(`event: message\ndata: ${JSON.stringify(message)}\n\n`, {
		status: 200,
		headers: { "content-type": "text/event-stream" },
	});
