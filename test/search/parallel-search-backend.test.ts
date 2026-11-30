import { assert, describe, it } from "@effect/vitest";
import { Effect, Option } from "effect";

import { parallelSearchBackend } from "../../src/search/parallel-search-backend.ts";
import { FakeWeb, type FakeWebResponder, respondInSequence } from "../support/fake-web.ts";
import { jsonResponse, mcpTextResult, providerConfig, searchRequest, searchResult } from "../support/search-fixtures.ts";
import { searchProviderMcpClientTestLayer } from "../support/test-layers.ts";

const search = (request = searchRequest()) =>
	Effect.flatMap(parallelSearchBackend(providerConfig("parallel", "parallel-key")), (backend) => backend.search(request));

const withParallel = (respond: FakeWebResponder) => Effect.provide(searchProviderMcpClientTestLayer(respond));

const STRUCTURED_RESULTS = {
	search_id: "search_123",
	results: [
		{
			url: "https://effect.website/docs/",
			title: "  Effect Documentation  ",
			publish_date: "2026-02-01",
			excerpts: ["Effect is a TypeScript library.", "It models failures as values."],
		},
		{ url: "https://example.com/untitled", title: null, publish_date: null, excerpts: [] },
		{ url: "file:///etc/passwd", title: "Local file", excerpts: ["not public"] },
		{ url: "https://example.com/malformed", excerpts: "not an array" },
		"not an object",
	],
};

const NORMALIZED_RESULTS = [
	searchResult("Effect Documentation", "https://effect.website/docs/", {
		snippet: Option.some("Effect is a TypeScript library.\n\nIt models failures as values."),
		publishedAt: Option.some("2026-02-01"),
		source: Option.some("Parallel"),
	}),
	searchResult("https://example.com/untitled", "https://example.com/untitled", { source: Option.some("Parallel") }),
];

describe("parallelSearchBackend", () => {
	it.effect("calls web_search with the query as objective and search query, authenticated", () =>
		Effect.gen(function* () {
			yield* search(searchRequest({ query: "effect schema" }));

			const [request] = yield* Effect.flatMap(FakeWeb, (web) => web.requests);
			assert.strictEqual(request?.url, "https://search.parallel.example/mcp");
			assert.strictEqual(request?.headers["authorization"], "Bearer parallel-key");
			assert.deepStrictEqual(JSON.parse(request?.body ?? "").params, {
				name: "web_search",
				arguments: { objective: "effect schema", search_queries: ["effect schema"] },
			});
		}).pipe(withParallel(() => jsonResponse(mcpTextResult([], { structuredContent: STRUCTURED_RESULTS })))),
	);

	it.effect("normalizes structured results, skipping entries without a public URL or in another shape", () =>
		Effect.gen(function* () {
			assert.deepStrictEqual(yield* search(), NORMALIZED_RESULTS);
		}).pipe(withParallel(() => jsonResponse(mcpTextResult([], { structuredContent: STRUCTURED_RESULTS })))),
	);

	it.effect("reads the same results from a JSON text block when there is no structured content", () =>
		Effect.gen(function* () {
			assert.deepStrictEqual(yield* search(), NORMALIZED_RESULTS);
		}).pipe(withParallel(() => jsonResponse(mcpTextResult([JSON.stringify(STRUCTURED_RESULTS)])))),
	);

	it.effect("returns at most the requested number of results", () =>
		Effect.gen(function* () {
			assert.lengthOf(yield* search(searchRequest({ maxResults: 1 })), 1);
		}).pipe(withParallel(() => jsonResponse(mcpTextResult([], { structuredContent: STRUCTURED_RESULTS })))),
	);

	it.effect("fails with ProtocolInvalid when the result carries no search results", () =>
		Effect.gen(function* () {
			const noResultsKey = yield* Effect.flip(search());
			const notJson = yield* Effect.flip(search());

			assert.strictEqual(noResultsKey.reason, "ProtocolInvalid");
			assert.strictEqual(notJson.reason, "ProtocolInvalid");
		}).pipe(
			withParallel(
				respondInSequence(
					() => jsonResponse(mcpTextResult([], { structuredContent: { search_id: "x" } })),
					() => jsonResponse(mcpTextResult(["plain words"])),
				),
			),
		),
	);

	it.effect("surfaces Parallel's own explanation of a failure", () =>
		Effect.gen(function* () {
			const error = yield* Effect.flip(search());

			assert.strictEqual(error.reason, "ProviderReturnedError");
			assert.strictEqual(error.provider, "parallel");
			assert.strictEqual(error.message, "Parallel: Monthly quota exhausted. Change the query or retry later.");
		}).pipe(
			withParallel(() => jsonResponse({ jsonrpc: "2.0", id: 1, error: { code: -32000, message: "Monthly quota exhausted." } })),
		),
	);
});
