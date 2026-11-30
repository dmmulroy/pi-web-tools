import { assert, describe, it } from "@effect/vitest";
import { Effect, Option } from "effect";

import { exaSearchBackend, exaSearchType } from "../../src/search/exa-search-backend.ts";
import { FakeWeb, type FakeWebResponder } from "../support/fake-web.ts";
import {
	EXA_RESULTS_TEXT,
	jsonResponse,
	mcpTextResult,
	providerConfig,
	searchRequest,
	sseResponse,
} from "../support/search-fixtures.ts";
import { searchProviderMcpClientTestLayer } from "../support/test-layers.ts";

const search = (request = searchRequest()) =>
	Effect.flatMap(exaSearchBackend(providerConfig("exa")), (backend) => backend.search(request));

const withExa = (respond: FakeWebResponder) => Effect.provide(searchProviderMcpClientTestLayer(respond));

const sentArguments = Effect.map(
	Effect.flatMap(FakeWeb, (web) => web.requests),
	(requests) => requests.map((request) => JSON.parse(request.body).params),
);

describe("exaSearchBackend", () => {
	it.effect("calls web_search_exa with the query, result count, and search type", () =>
		Effect.gen(function* () {
			yield* search(searchRequest({ query: "hono cloudflare testing", maxResults: 5, depth: "fast" }));

			assert.deepStrictEqual(yield* sentArguments, [
				{
					name: "web_search_exa",
					arguments: {
						query: "hono cloudflare testing",
						type: "fast",
						numResults: 5,
						livecrawl: "fallback",
						contextMaxCharacters: 2000,
					},
				},
			]);
		}).pipe(withExa(() => sseResponse(mcpTextResult([EXA_RESULTS_TEXT])))),
	);

	it.effect("normalizes Exa's text results", () =>
		Effect.gen(function* () {
			const results = yield* search();

			assert.deepStrictEqual(
				results.map((result) => ({ title: result.title, url: String(result.url), snippet: Option.getOrNull(result.snippet) })),
				[
					{
						title: "Cloudflare Testing - Hono",
						url: "https://hono.dev/examples/cloudflare-vitest",
						snippet: "Use env from cloudflare:test with app.request().",
					},
					{
						title: "Test APIs · Cloudflare Workers docs",
						url: "https://developers.cloudflare.com/workers/testing/vitest-integration/test-apis/",
						snippet: "fetchMock.disableNetConnect()",
					},
				],
			);
		}).pipe(withExa(() => sseResponse(mcpTextResult([EXA_RESULTS_TEXT])))),
	);

	it.effect("returns at most the requested number of results", () =>
		Effect.gen(function* () {
			const results = yield* search(searchRequest({ maxResults: 1 }));

			assert.lengthOf(results, 1);
		}).pipe(withExa(() => jsonResponse(mcpTextResult([EXA_RESULTS_TEXT])))),
	);

	it.effect("returns no results when Exa says nothing was found", () =>
		Effect.gen(function* () {
			assert.deepStrictEqual(yield* search(), []);
		}).pipe(withExa(() => jsonResponse(mcpTextResult(["No results found for this query."])))),
	);

	it.effect("fails with NoRecognizedResults, keeping the raw text, when the text holds no readable results", () =>
		Effect.gen(function* () {
			const error = yield* Effect.flip(search());

			assert.strictEqual(error.reason, "NoRecognizedResults");
			assert.strictEqual(error.provider, "exa");
			assert.deepStrictEqual(error.responseText, Option.some("Exa changed its output format to this sentence."));
			assert.notInclude(error.message, "Exa changed its output format");
		}).pipe(withExa(() => jsonResponse(mcpTextResult(["Exa changed its output format to this sentence."])))),
	);

	it.effect("fails with ProtocolInvalid when the tool result has no text at all", () =>
		Effect.gen(function* () {
			const error = yield* Effect.flip(search());

			assert.strictEqual(error.reason, "ProtocolInvalid");
		}).pipe(withExa(() => jsonResponse(mcpTextResult([])))),
	);
});

describe("exaSearchType", () => {
	it("sends fast for deep, which Exa no longer offers", () => {
		assert.strictEqual(exaSearchType("deep"), "fast");
		assert.strictEqual(exaSearchType("fast"), "fast");
		assert.strictEqual(exaSearchType("auto"), "auto");
	});
});
