import { assert, describe, it } from "@effect/vitest";
import { Arbitrary, Effect, Fiber, Layer, Option, Schema } from "effect";
import { TestClock } from "effect/testing";

import { toolParametersJsonSchema } from "../../src/pi/pi-tool-arguments.ts";
import { piToolRunner } from "../../src/pi/pi-tool-runner.ts";
import {
	executeWebSearch,
	formatSearchResults,
	renderWebSearchCall,
	renderWebSearchResult,
	type WebSearchDetails,
	webSearchTool,
	WebSearchParameters,
	webSearchParametersJsonSchema,
} from "../../src/pi/websearch-tool.ts";
import { HostName, SingleLineText } from "../support/arbitraries.ts";
import { FakeWeb, type FakeWebRequest, type FakeWebResponder, textResponse } from "../support/fake-web.ts";
import { SavedToolOutputs } from "../support/in-memory-tool-output-store.ts";
import { plainTheme, rendered, taggedTheme } from "../support/rendering.ts";
import {
	EXA_RESULTS_TEXT,
	jsonResponse,
	mcpTextResult,
	PROVIDER_ENDPOINTS,
	searchResult,
	sseResponse,
} from "../support/search-fixtures.ts";
import { webSearchToolTestLayer } from "../support/test-layers.ts";

const withProviders = (respond: FakeWebResponder, variables?: Readonly<Record<string, string>>) =>
	Effect.provide(webSearchToolTestLayer(respond, variables));

const textOf = (result: { readonly content: ReadonlyArray<{ readonly type: string; readonly text?: string }> }): string =>
	result.content.flatMap((block) => (block.text === undefined ? [] : [block.text])).join("\n");

const failureMessage = (rawArguments: unknown) =>
	Effect.map(Effect.flip(executeWebSearch(rawArguments, Option.none())), (error) => error.message);

const sentTo = (provider: keyof typeof PROVIDER_ENDPOINTS, requests: ReadonlyArray<FakeWebRequest>) =>
	requests.filter((request) => request.url === PROVIDER_ENDPOINTS[provider]);

const sentRequests = Effect.flatMap(FakeWeb, (web) => web.requests);

/** Answers by provider endpoint. */
const providers =
	(answers: { readonly exa: FakeWebResponder; readonly parallel?: FakeWebResponder }): FakeWebResponder =>
	(request) =>
		request.url === PROVIDER_ENDPOINTS.exa
			? answers.exa(request)
			: (answers.parallel ?? (() => textResponse("unconfigured", { status: 500 })))(request);

const exaFinds: FakeWebResponder = () => sseResponse(mcpTextResult([EXA_RESULTS_TEXT]));

const parallelFinds: FakeWebResponder = () =>
	jsonResponse(
		mcpTextResult([], {
			structuredContent: { results: [{ url: "https://effect.website/", title: "Effect", excerpts: ["Typed effects."] }] },
		}),
	);

const rateLimits =
	(retryAfterSeconds: number, message: string): FakeWebResponder =>
	() =>
		jsonResponse({ error: { message } }, { status: 429, headers: { "retry-after": String(retryAfterSeconds) } });

describe("executeWebSearch", () => {
	it.effect("searches the primary provider with the defaults and lists the results for the model", () =>
		Effect.gen(function* () {
			const result = yield* executeWebSearch({ query: "  hono cloudflare testing  " }, Option.none());

			assert.strictEqual(
				textOf(result),
				[
					"Search results for: hono cloudflare testing",
					"",
					"1. Cloudflare Testing - Hono",
					"   URL: https://hono.dev/examples/cloudflare-vitest",
					"   Snippet: Use env from cloudflare:test with app.request().",
					"",
					"2. Test APIs · Cloudflare Workers docs",
					"   URL: https://developers.cloudflare.com/workers/testing/vitest-integration/test-apis/",
					"   Published: 2026-03-18T20:14:02.561Z",
					"   Snippet: fetchMock.disableNetConnect()",
				].join("\n"),
			);
			assert.deepStrictEqual(result.details, {
				query: "hono cloudflare testing",
				depth: "auto",
				maxResults: 8,
				provider: "exa",
				resultCount: 2,
				truncated: false,
				results: [
					{
						title: "Cloudflare Testing - Hono",
						url: "https://hono.dev/examples/cloudflare-vitest",
						snippet: "Use env from cloudflare:test with app.request().",
					},
					{
						title: "Test APIs · Cloudflare Workers docs",
						url: "https://developers.cloudflare.com/workers/testing/vitest-integration/test-apis/",
						snippet: "fetchMock.disableNetConnect()",
						publishedAt: "2026-03-18T20:14:02.561Z",
					},
				],
			});
			const [request] = yield* sentRequests;
			assert.deepStrictEqual(JSON.parse(request?.body ?? "").params.arguments, {
				query: "hono cloudflare testing",
				type: "auto",
				numResults: 8,
				livecrawl: "fallback",
				contextMaxCharacters: 2000,
			});
		}).pipe(withProviders(providers({ exa: exaFinds }))),
	);

	it.effect("passes depth through and clamps maxResults to 1 through 20", () =>
		Effect.gen(function* () {
			const many = yield* executeWebSearch({ query: "effect", maxResults: 500, depth: "deep" }, Option.none());
			const few = yield* executeWebSearch({ query: "effect", maxResults: 0 }, Option.none());

			assert.strictEqual(many.details.maxResults, 20);
			assert.strictEqual(many.details.depth, "deep");
			assert.strictEqual(few.details.maxResults, 1);
			assert.strictEqual(few.details.resultCount, 1);
			const sent = (yield* sentRequests).map((request) => JSON.parse(request.body).params.arguments);
			assert.deepStrictEqual(
				sent.map((sentArguments) => [sentArguments.numResults, sentArguments.type]),
				[
					[20, "fast"],
					[1, "auto"],
				],
			);
		}).pipe(withProviders(providers({ exa: exaFinds }))),
	);

	it.effect("sends one progress update, before the search, naming the query and primary provider", () =>
		Effect.gen(function* () {
			const updates: Array<{ readonly text: string; readonly details: WebSearchDetails }> = [];

			yield* executeWebSearch(
				{ query: 'say "hi"' },
				Option.some((update) => updates.push({ text: textOf(update), details: update.details })),
			);

			assert.deepStrictEqual(updates, [
				{
					text: 'Searching for "say \\"hi\\""...',
					details: { query: 'say "hi"', depth: "auto", maxResults: 8, provider: "exa", resultCount: 0, results: [] },
				},
			]);
		}).pipe(withProviders(providers({ exa: exaFinds }))),
	);

	it.effect("serves from the fallback while the primary is rate limited, without asking the primary again", () =>
		Effect.gen(function* () {
			const first = yield* executeWebSearch({ query: "effect" }, Option.none());
			const second = yield* executeWebSearch({ query: "effect" }, Option.none());

			assert.strictEqual(first.details.provider, "parallel");
			assert.strictEqual(second.details.provider, "parallel");
			assert.deepStrictEqual(first.details.results, [
				{ title: "Effect", url: "https://effect.website/", snippet: "Typed effects.", source: "Parallel" },
			]);
			const requests = yield* sentRequests;
			assert.lengthOf(sentTo("exa", requests), 1);
			assert.lengthOf(sentTo("parallel", requests), 2);
		}).pipe(withProviders(providers({ exa: rateLimits(30, "Free tier exhausted."), parallel: parallelFinds }))),
	);

	it.effect("returns to the primary once its cooldown has passed", () =>
		Effect.gen(function* () {
			yield* executeWebSearch({ query: "effect" }, Option.none());
			yield* TestClock.adjust("30 seconds");
			yield* Effect.exit(executeWebSearch({ query: "effect" }, Option.none()));

			assert.lengthOf(sentTo("exa", yield* sentRequests), 2);
		}).pipe(withProviders(providers({ exa: rateLimits(30, "Free tier exhausted."), parallel: parallelFinds }))),
	);

	it.effect("tells the model how long to stop searching when every provider is rate limited", () =>
		Effect.gen(function* () {
			assert.strictEqual(
				yield* failureMessage({ query: "effect" }),
				"All configured search providers (exa, parallel) are rate limited. Do not retry websearch for ~45s; it will fail until then. Meanwhile use webfetch on known URLs or continue without search.",
			);
		}).pipe(
			withProviders(providers({ exa: rateLimits(120, "Exa limit."), parallel: rateLimits(45, "Parallel limit.") })),
		),
	);

	it.effect("keeps a lone provider's explanation of its rate limit", () =>
		Effect.gen(function* () {
			assert.strictEqual(
				yield* failureMessage({ query: "effect" }),
				"Exa (429): Create an API key at dashboard.exa.ai. Do not retry websearch for ~30s; it will fail until then. Meanwhile use webfetch on known URLs or continue without search.",
			);
		}).pipe(
			withProviders(providers({ exa: rateLimits(30, "Create an API key at dashboard.exa.ai.") }), {
				PI_WEB_TOOLS_EXA_ENDPOINT: PROVIDER_ENDPOINTS.exa,
			}),
		),
	);

	it.effect("saves an unrecognized provider response and names the file in the failure", () =>
		Effect.gen(function* () {
			assert.strictEqual(
				yield* failureMessage({ query: "effect" }),
				"Search provider exa returned an unrecognized response format. Retry with a different query, or use webfetch on known URLs. Raw provider response saved to /tmp/pi-websearch-1/unrecognized-exa-response.txt",
			);
			assert.deepStrictEqual(yield* Effect.flatMap(SavedToolOutputs, (outputs) => outputs.all), [
				{
					directoryPrefix: "pi-websearch-",
					fileName: "unrecognized-exa-response.txt",
					content: "Results now arrive as prose, with no labels.",
					path: "/tmp/pi-websearch-1/unrecognized-exa-response.txt",
				},
			]);
		}).pipe(
			withProviders(providers({ exa: () => jsonResponse(mcpTextResult(["Results now arrive as prose, with no labels."])) }), {
				PI_WEB_TOOLS_EXA_ENDPOINT: PROVIDER_ENDPOINTS.exa,
			}),
		),
	);

	it.effect("reports a provider's invalid response without repeating its body", () =>
		Effect.gen(function* () {
			assert.strictEqual(
				yield* failureMessage({ query: "effect" }),
				"Search provider exa returned an invalid response. Retry later, or use webfetch on known URLs.",
			);
		}).pipe(withProviders(providers({ exa: () => textResponse("<html>internal gateway detail</html>") }))),
	);

	it.effect("rejects an empty query and malformed arguments before calling a provider", () =>
		Effect.gen(function* () {
			assert.strictEqual(
				yield* failureMessage({ query: "   " }),
				"Invalid websearch arguments: query: Search query cannot be empty. Fix the arguments and call websearch again.",
			);
			assert.include(yield* failureMessage({ query: "effect", depth: "thorough" }), 'depth: Expected "auto" | "fast" | "deep"');
			assert.include(yield* failureMessage({ query: "effect", maxResults: "8" }), "maxResults: Expected number");
			assert.include(yield* failureMessage({ query: "effect", url: "https://example.com" }), "url: Unknown field");
			assert.lengthOf(yield* sentRequests, 0);
		}).pipe(withProviders(providers({ exa: exaFinds }))),
	);

	it.effect("abandons a search after 25 seconds and aborts the provider request", () =>
		Effect.gen(function* () {
			const fiber = yield* Effect.forkChild(failureMessage({ query: "effect" }));
			yield* TestClock.adjust("24999 millis");
			assert.isUndefined(fiber.pollUnsafe());

			yield* TestClock.adjust("1 millis");

			assert.strictEqual(
				yield* Fiber.join(fiber),
				"Web search timed out after 25s. Retry once, or use webfetch on known URLs.",
			);
			const [request] = yield* sentRequests;
			assert.isTrue(request?.signal.aborted);
		}).pipe(withProviders(() => new Promise<Response>(() => {}))),
	);

	it.effect.prop(
		"never returns more results than asked for, whatever maxResults is",
		[Schema.Finite],
		([maxResults]) =>
			Effect.gen(function* () {
				const result = yield* executeWebSearch({ query: "effect", maxResults }, Option.none());

				assert.isAtLeast(result.details.maxResults, 1);
				assert.isAtMost(result.details.maxResults, 20);
				assert.isAtMost(result.details.resultCount, result.details.maxResults);
				assert.lengthOf(result.details.results, result.details.resultCount);
			}).pipe(withProviders(providers({ exa: exaFinds }))),
	);
});

describe("webSearchTool", () => {
	// Pi supplies an extension context; the tool does not use it.
	const unusedContext = undefined as never;

	const rejectionOf = (promise: Promise<unknown>): Promise<string> =>
		promise.then(
			() => "resolved",
			(error: unknown) => (error instanceof Error ? error.message : "not an Error"),
		);

	it("advertises the JSON Schema derived from the Effect Schema its calls are decoded with", () => {
		assert.deepStrictEqual(webSearchParametersJsonSchema, toolParametersJsonSchema(WebSearchParameters));
	});

	it("advertises its name and a JSON Schema for its parameters", () => {
		const tool = webSearchTool(piToolRunner(webSearchToolTestLayer(exaFinds), { memoMap: Layer.makeMemoMapUnsafe() }));

		assert.strictEqual(tool.name, "websearch");
		assert.deepStrictEqual(tool.parameters, {
			type: "object",
			properties: {
				query: { type: "string", description: "Search query." },
				maxResults: {
					type: "number",
					description: "Maximum number of results to return. Overrides the web-tools search default max results setting.",
				},
				depth: {
					type: "string",
					enum: ["auto", "fast", "deep"],
					description: "Search depth. Overrides the web-tools search default depth setting. Provider support may vary.",
				},
			},
			required: ["query"],
		});
	});

	it("keeps provider cooldowns between calls, for the life of its runner", async () => {
		const requests: Array<string> = [];
		const runner = piToolRunner(
			webSearchToolTestLayer((request) => {
				requests.push(request.url);
				return rateLimits(600, "Limit reached.")(request);
			}),
			{ memoMap: Layer.makeMemoMapUnsafe() },
		);
		const tool = webSearchTool(runner);

		const first = await rejectionOf(tool.execute("call-1", { query: "effect" }, undefined, undefined, unusedContext));
		const second = await rejectionOf(tool.execute("call-2", { query: "effect" }, undefined, undefined, unusedContext));

		assert.match(first, /^All configured search providers \(exa, parallel\) are rate limited\./);
		assert.match(second, /^All configured search providers \(exa, parallel\) are rate limited\./);
		// The second call reached no provider: both were still cooling down.
		assert.lengthOf(requests, 2);
		await runner.dispose();
	});

	it("fails every call with the configuration error when no endpoint is configured", async () => {
		const runner = piToolRunner(webSearchToolTestLayer(exaFinds, {}), { memoMap: Layer.makeMemoMapUnsafe() });
		const tool = webSearchTool(runner);

		const rejection = await rejectionOf(tool.execute("call-1", { query: "effect" }, undefined, undefined, unusedContext));

		assert.match(rejection, /^Pi Web Tools configuration error: PI_WEB_TOOLS_EXA_ENDPOINT is required for websearch\./);
		await runner.dispose();
	});

	it("rejects with a cancellation message when Pi aborts the call", async () => {
		const requestSeen = Promise.withResolvers<void>();
		const runner = piToolRunner(
			webSearchToolTestLayer(() => {
				requestSeen.resolve();
				return new Promise<Response>(() => {});
			}),
			{ memoMap: Layer.makeMemoMapUnsafe() },
		);
		const controller = new AbortController();

		const pending = rejectionOf(
			webSearchTool(runner).execute("call-1", { query: "effect" }, controller.signal, undefined, unusedContext),
		);
		await requestSeen.promise;
		controller.abort();

		assert.strictEqual(await pending, "Web search cancelled");
		await runner.dispose();
	});
});

describe("formatSearchResults", () => {
	it("lists each result's URL first, then whichever details are known", () => {
		const output = formatSearchResults("example query", [
			searchResult("Example Domain", "https://example.com/", { snippet: Option.some("Documentation-safe example domain.") }),
			searchResult("Everything", "https://example.org/all", {
				snippet: Option.some("All fields."),
				publishedAt: Option.some("2026-01-02"),
				source: Option.some("Parallel"),
				score: Option.some(0.5),
			}),
		]);

		assert.strictEqual(
			output,
			[
				"Search results for: example query",
				"",
				"1. Example Domain",
				"   URL: https://example.com/",
				"   Snippet: Documentation-safe example domain.",
				"",
				"2. Everything",
				"   URL: https://example.org/all",
				"   Published: 2026-01-02",
				"   Source: Parallel",
				"   Score: 0.5",
				"   Snippet: All fields.",
			].join("\n"),
		);
	});

	it("says so when nothing was found", () => {
		assert.strictEqual(formatSearchResults("nothing", []), "Search results for: nothing\n\nNo results found.");
	});

	it.prop(
		"numbers every result in order and shows each title and URL exactly once",
		[
			Arbitrary.array(Arbitrary.all({ title: Arbitrary.schema(SingleLineText), host: HostName }), {
				minLength: 1,
				maxLength: 12,
			}),
		],
		([entries]) => {
			const results = entries.map((entry, index) => searchResult(entry.title, `https://${entry.host}/${index}`));

			const lines = formatSearchResults("q", results).split("\n");

			assert.deepStrictEqual(
				lines.filter((line) => /^\d+\. /.test(line)),
				results.map((result, index) => `${index + 1}. ${result.title}`),
			);
			assert.deepStrictEqual(
				lines.filter((line) => line.startsWith("   URL: ")),
				results.map((result) => `   URL: ${result.url}`),
			);
		},
	);
});

describe("renderWebSearchCall", () => {
	it("shows the query, the depth when it is not automatic, and the result limit", () => {
		assert.strictEqual(rendered(renderWebSearchCall({ query: "effect" }, plainTheme)), 'websearch "effect"');
		assert.strictEqual(
			rendered(renderWebSearchCall({ query: "effect", depth: "fast", maxResults: 3 }, plainTheme)),
			'websearch "effect" (fast) limit=3',
		);
		assert.strictEqual(rendered(renderWebSearchCall({ query: "effect", depth: "auto" }, plainTheme)), 'websearch "effect"');
	});

	it("draws incomplete or malformed arguments without failing", () => {
		assert.strictEqual(rendered(renderWebSearchCall({}, plainTheme)), 'websearch ""');
		assert.strictEqual(rendered(renderWebSearchCall(undefined, plainTheme)), 'websearch ""');
		assert.strictEqual(rendered(renderWebSearchCall({ query: ["not", "text"] }, plainTheme)), 'websearch ""');
	});
});

describe("renderWebSearchResult", () => {
	const details: WebSearchDetails = {
		query: "effect",
		depth: "auto",
		maxResults: 8,
		provider: "parallel",
		resultCount: 2,
		truncated: true,
		fullOutputPath: "/tmp/pi-websearch-1/output.txt",
		results: [],
	};
	const result = { content: [{ type: "text", text: "Search results for: effect\n\n1. Effect" }], details };
	const collapsed = { expanded: false, isPartial: false };
	const expanded = { expanded: true, isPartial: false };

	it("shows progress while the call is running", () => {
		assert.strictEqual(rendered(renderWebSearchResult(result, { expanded: false, isPartial: true }, plainTheme, {})), "Searching...");
	});

	it("shows a failed call as an error with its message, not as zero results", () => {
		const failed = { content: [{ type: "text", text: "Search provider exa could not be reached." }] };

		assert.strictEqual(
			rendered(renderWebSearchResult(failed, collapsed, taggedTheme, { isError: true })),
			"<error>✗ Search provider exa could not be reached.</error>",
		);
		assert.strictEqual(rendered(renderWebSearchResult({ content: [] }, collapsed, plainTheme, { isError: true })), "✗ Search failed");
	});

	it("summarizes a collapsed result with the serving provider and the host's expand hint", () => {
		const drawn = rendered(renderWebSearchResult(result, collapsed, plainTheme, { keyHint: () => "HOST ctrl+o for details" }));

		assert.strictEqual(drawn, "✓ 2 results (parallel) [truncated] HOST ctrl+o for details");
	});

	it("previews the results and names the saved file when expanded", () => {
		const drawn = rendered(
			renderWebSearchResult(result, expanded, plainTheme, {
				keyHint: () => {
					throw new Error("an expanded result must not request a key hint");
				},
			}),
		);

		assert.strictEqual(
			drawn,
			"✓ 2 results (parallel) [truncated]\nSearch results for: effect\n\n1. Effect\nFull output: /tmp/pi-websearch-1/output.txt",
		);
	});

	it("draws a result stored without details", () => {
		assert.match(rendered(renderWebSearchResult({ content: [] }, collapsed, plainTheme, {})), /^✓ 0 results \S/);
	});
});
