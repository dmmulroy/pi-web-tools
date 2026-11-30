import { assert, describe, it } from "@effect/vitest";
import { Effect, Fiber, Layer, Option, Schema } from "effect";
import { TestClock } from "effect/testing";

import { toolParametersJsonSchema } from "../../src/pi/pi-tool-arguments.ts";
import { piToolRunner } from "../../src/pi/pi-tool-runner.ts";
import {
	executeWebFetch,
	renderWebFetchCall,
	renderWebFetchResult,
	type WebFetchDetails,
	webFetchTool,
	WebFetchParameters,
	webFetchParametersJsonSchema,
} from "../../src/pi/webfetch-tool.ts";
import { Credential, HostName } from "../support/arbitraries.ts";
import { FakeWeb, type FakeWebResponder, textResponse } from "../support/fake-web.ts";
import { SavedToolOutputs } from "../support/in-memory-tool-output-store.ts";
import { plainTheme, rendered, taggedTheme } from "../support/rendering.ts";
import { webFetchToolTestLayer } from "../support/test-layers.ts";

const withWeb = (respond: FakeWebResponder) => Effect.provide(webFetchToolTestLayer(respond));

const textOf = (result: { readonly content: ReadonlyArray<{ readonly type: string; readonly text?: string }> }): string =>
	result.content.flatMap((block) => (block.text === undefined ? [] : [block.text])).join("\n");

const failureMessage = (rawArguments: unknown) =>
	Effect.map(Effect.flip(executeWebFetch(rawArguments, Option.none())), (error) => error.message);

const neverAnswers: FakeWebResponder = () => new Promise<Response>(() => {});

describe("executeWebFetch", () => {
	it.effect("fetches a page as Markdown by default and reports what it fetched", () =>
		Effect.gen(function* () {
			const result = yield* executeWebFetch({ url: " https://example.com/docs " }, Option.none());

			assert.strictEqual(textOf(result), "# Guide\n\nRead this.");
			assert.deepStrictEqual(result.details, {
				requestedUrl: "https://example.com/docs",
				finalUrl: "https://example.com/docs",
				format: "markdown",
				status: 200,
				mime: "text/html",
				contentType: "text/html; charset=utf-8",
				charset: "utf-8",
				decoder: "utf-8",
				bytes: 70,
				truncated: false,
			});
		}).pipe(
			withWeb(() =>
				textResponse("<html><body><main><h1>Guide</h1><p>Read this.</p></main></body></html>", {
					headers: { "content-type": "text/html; charset=utf-8" },
				}),
			),
		),
	);

	it.effect("sends one progress update, before the request, naming the URL", () =>
		Effect.gen(function* () {
			const updates: Array<{ readonly text: string; readonly requestsSentBefore: number; readonly details: WebFetchDetails }> = [];
			const web = yield* FakeWeb;

			yield* executeWebFetch(
				{ url: "https://example.com/", format: "text" },
				Option.some((update) =>
					updates.push({
						text: textOf(update),
						requestsSentBefore: Effect.runSync(web.requests).length,
						details: update.details,
					}),
				),
			);

			assert.deepStrictEqual(updates, [
				{
					text: "Fetching https://example.com/...",
					requestsSentBefore: 0,
					details: {
						requestedUrl: "https://example.com/",
						finalUrl: "https://example.com/",
						format: "text",
						status: 0,
						mime: "",
						contentType: "",
						bytes: 0,
					},
				},
			]);
		}).pipe(withWeb(() => textResponse("ok"))),
	);

	it.effect("returns an image inline, with a text line describing it", () =>
		Effect.gen(function* () {
			const result = yield* executeWebFetch({ url: "https://example.com/logo.png" }, Option.none());

			assert.deepStrictEqual(result.content, [
				{ type: "text", text: "Fetched image from https://example.com/logo.png (image/png, 3B)" },
				{ type: "image", data: "AQID", mimeType: "image/png" },
			]);
			assert.strictEqual(result.details.image, true);
			assert.doesNotHaveAnyKeys(result.details, ["truncated", "charset", "decoder", "fullOutputPath"]);
		}).pipe(withWeb(() => new Response(Uint8Array.of(1, 2, 3), { headers: { "content-type": "image/png" } }))),
	);

	it.effect("truncates a long page and saves all of it", () =>
		Effect.gen(function* () {
			const result = yield* executeWebFetch({ url: "https://example.com/long", format: "text" }, Option.none());

			assert.strictEqual(result.details.truncated, true);
			assert.strictEqual(result.details.fullOutputPath, "/tmp/pi-webfetch-1/output.txt");
			assert.include(textOf(result), "Full output saved to: /tmp/pi-webfetch-1/output.txt]");
			const [saved] = yield* Effect.flatMap(SavedToolOutputs, (outputs) => outputs.all);
			assert.strictEqual(saved?.content.split("\n").length, 5_000);
		}).pipe(withWeb(() => textResponse(Array.from({ length: 5_000 }, (_, index) => `line ${index}`).join("\n")))),
	);

	it.effect("rejects arguments that are missing, mistyped, or unknown before sending anything", () =>
		Effect.gen(function* () {
			assert.strictEqual(
				yield* failureMessage({ url: "https://example.com", format: "pdf" }),
				'Invalid webfetch arguments: format: Expected "markdown" | "text" | "html". Fix the arguments and call webfetch again.',
			);
			assert.include(yield* failureMessage({ url: "https://example.com", depth: "auto" }), "depth: Unknown field");
			assert.include(yield* failureMessage({ url: "https://example.com", timeout: "30" }), "timeout: Expected number");
			assert.include(yield* failureMessage({}), "url: Required field is missing");
			assert.include(yield* failureMessage({ url: "   " }), "url: URL cannot be empty");
			assert.include(yield* failureMessage({ url: "ftp://example.com" }), "url: URL must start with http:// or https://");
			assert.lengthOf(yield* Effect.flatMap(FakeWeb, (web) => web.requests), 0);
		}).pipe(withWeb(() => textResponse("unreachable"))),
	);

	it.effect("passes a fetch failure through with its guidance", () =>
		Effect.gen(function* () {
			assert.match(
				yield* failureMessage({ url: "https://example.com/gone" }),
				/^Request failed \(HTTP 404\)\. This URL may be guessed or outdated\./,
			);
			assert.match(yield* failureMessage({ url: "http://localhost:3000/" }), /^Blocked private or local host localhost\./);
		}).pipe(withWeb(() => textResponse("missing", { status: 404 }))),
	);

	it.effect("abandons a call at the default 30 seconds and aborts its request", () =>
		Effect.gen(function* () {
			const fiber = yield* Effect.forkChild(failureMessage({ url: "https://example.com/slow" }));
			yield* TestClock.adjust("29999 millis");
			assert.isUndefined(fiber.pollUnsafe());

			yield* TestClock.adjust("1 millis");

			assert.strictEqual(
				yield* Fiber.join(fiber),
				"Web fetch timed out after 30s. The site did not answer in time; retry with a larger timeout (up to 120), or use another source.",
			);
			const [request] = yield* Effect.flatMap(FakeWeb, (web) => web.requests);
			assert.isTrue(request?.signal.aborted);
		}).pipe(withWeb(neverAnswers)),
	);

	it.effect.prop(
		"bounds every call by its timeout argument, rounded and clamped to 1 through 120 seconds",
		[Schema.Finite],
		([timeout]) =>
			Effect.gen(function* () {
				const fiber = yield* Effect.forkChild(failureMessage({ url: "https://example.com/slow", timeout }));
				const expectedSeconds = Math.max(1, Math.min(120, Math.round(timeout)));

				yield* TestClock.adjust(`${expectedSeconds * 1_000 - 1} millis`);
				assert.isUndefined(fiber.pollUnsafe(), "still running just before the deadline");
				yield* TestClock.adjust("1 millis");

				assert.include(yield* Fiber.join(fiber), `Web fetch timed out after ${expectedSeconds}s.`);
			}).pipe(withWeb(neverAnswers)),
	);

	it.effect.prop(
		"never repeats URL credentials in a failure",
		{ user: Credential, password: Credential, host: HostName },
		({ user, password, host }) =>
			Effect.gen(function* () {
				const message = yield* failureMessage({ url: `https://${user}:${password}@${host}/private` });

				assert.strictEqual(
					message,
					"Invalid webfetch arguments: url: URL credentials (user:password@host) are not supported. Fix the arguments and call webfetch again.",
				);
			}).pipe(withWeb(() => textResponse("unreachable"))),
	);
});

describe("webFetchTool", () => {
	const toolOver = (respond: FakeWebResponder) => {
		const runner = piToolRunner(webFetchToolTestLayer(respond), { memoMap: Layer.makeMemoMapUnsafe() });
		return { tool: webFetchTool(runner), runner };
	};

	// Pi supplies an extension context; the tool does not use it.
	const unusedContext = undefined as never;

	it("advertises the JSON Schema derived from the Effect Schema its calls are decoded with", () => {
		assert.deepStrictEqual(webFetchParametersJsonSchema, toolParametersJsonSchema(WebFetchParameters));
	});

	it("advertises its name, guidance, and a JSON Schema for its parameters", () => {
		const { tool } = toolOver(() => textResponse("ok"));

		assert.strictEqual(tool.name, "webfetch");
		assert.strictEqual(tool.label, "Web Fetch");
		assert.lengthOf(tool.promptGuidelines ?? [], 2);
		assert.deepStrictEqual(tool.parameters, {
			type: "object",
			properties: {
				url: { type: "string", description: "The http:// or https:// URL to fetch." },
				format: {
					type: "string",
					enum: ["markdown", "text", "html"],
					description: "Return format. Defaults to the web-tools fetch default format setting.",
				},
				timeout: {
					type: "number",
					description: "Optional timeout in seconds. Overrides the web-tools fetch timeout setting.",
				},
			},
			required: ["url"],
		});
	});

	it("resolves with the result of a successful call", async () => {
		const { tool, runner } = toolOver(() => textResponse("Plain page."));

		const result = await tool.execute("call-1", { url: "https://example.com/", format: "text" }, undefined, undefined, unusedContext);

		assert.strictEqual(textOf(result), "Plain page.");
		await runner.dispose();
	});

	it("rejects with a safe, actionable message when the call fails", async () => {
		const { tool, runner } = toolOver(() => textResponse("unreachable"));

		const rejection = await tool
			.execute("call-1", { url: "https://admin:hunter2@example.com/" }, undefined, undefined, unusedContext)
			.then(
				() => "resolved",
				(error: unknown) => (error instanceof Error ? error.message : "not an Error"),
			);

		assert.strictEqual(
			rejection,
			"Invalid webfetch arguments: url: URL credentials (user:password@host) are not supported. Fix the arguments and call webfetch again.",
		);
		await runner.dispose();
	});

	it("rejects with a cancellation message, and aborts the request, when Pi aborts the call", async () => {
		const requestSeen = Promise.withResolvers<AbortSignal>();
		const { tool, runner } = toolOver((request) => {
			requestSeen.resolve(request.signal);
			return new Promise<Response>(() => {});
		});
		const controller = new AbortController();

		const pending = tool
			.execute("call-1", { url: "https://example.com/slow" }, controller.signal, undefined, unusedContext)
			.then(
				() => "resolved",
				(error: unknown) => (error instanceof Error ? error.message : "not an Error"),
			);
		const requestSignal = await requestSeen.promise;
		controller.abort();

		assert.strictEqual(await pending, "Web fetch cancelled");
		assert.isTrue(requestSignal.aborted);
		await runner.dispose();
	});
});

describe("renderWebFetchCall", () => {
	it("shows the URL, and the format when it is not the default", () => {
		assert.strictEqual(rendered(renderWebFetchCall({ url: "https://example.com/a" }, plainTheme)), "webfetch https://example.com/a");
		assert.strictEqual(
			rendered(renderWebFetchCall({ url: "https://example.com/a", format: "html" }, plainTheme)),
			"webfetch https://example.com/a (html)",
		);
		assert.strictEqual(
			rendered(renderWebFetchCall({ url: "https://example.com/a", format: "markdown" }, plainTheme)),
			"webfetch https://example.com/a",
		);
	});

	it("draws incomplete or malformed arguments without failing", () => {
		assert.strictEqual(rendered(renderWebFetchCall({}, plainTheme)), "webfetch");
		assert.strictEqual(rendered(renderWebFetchCall(undefined, plainTheme)), "webfetch");
		assert.strictEqual(rendered(renderWebFetchCall({ url: 42 }, plainTheme)), "webfetch");
	});

	it.prop(
		"never draws URL credentials",
		{ user: Credential, password: Credential, host: HostName },
		({ user, password, host }) => {
			const drawn = rendered(renderWebFetchCall({ url: `https://${user}:${password}@${host}/x` }, plainTheme));
			assert.strictEqual(drawn, "webfetch <redacted>");
		},
	);
});

describe("renderWebFetchResult", () => {
	const details: WebFetchDetails = {
		requestedUrl: "https://example.com/",
		finalUrl: "https://example.com/",
		format: "markdown",
		status: 200,
		mime: "text/html",
		contentType: "text/html",
		bytes: 2_048,
		truncated: true,
		fullOutputPath: "/tmp/pi-webfetch-1/output.txt",
	};
	const result = { content: [{ type: "text", text: "First line\nSecond line" }], details };
	const collapsed = { expanded: false, isPartial: false };
	const expanded = { expanded: true, isPartial: false };

	it("shows progress while the call is running", () => {
		assert.strictEqual(rendered(renderWebFetchResult(result, { expanded: false, isPartial: true }, plainTheme, {})), "Fetching...");
	});

	it("shows a failed call as an error with its message, not as fetched", () => {
		const failed = { content: [{ type: "text", text: "Request failed (HTTP 404). Use websearch." }] };

		assert.strictEqual(
			rendered(renderWebFetchResult(failed, collapsed, taggedTheme, { isError: true })),
			"<error>✗ Request failed (HTTP 404). Use websearch.</error>",
		);
		assert.strictEqual(rendered(renderWebFetchResult({ content: [] }, collapsed, plainTheme, { isError: true })), "✗ Fetch failed");
	});

	it("summarizes a collapsed result and asks the host for the expand hint", () => {
		const hints: Array<[string, string]> = [];

		const drawn = rendered(
			renderWebFetchResult(result, collapsed, plainTheme, {
				keyHint: (keybinding, description) => {
					hints.push([keybinding, description]);
					return "HOST ctrl+o for details";
				},
			}),
		);

		assert.strictEqual(drawn, "✓ Fetched (text/html) 2.0KB [truncated] HOST ctrl+o for details");
		assert.deepStrictEqual(hints, [["app.tools.expand", "for details"]]);
	});

	it("falls back to Pi's own key hint on hosts that supply none", () => {
		assert.match(rendered(renderWebFetchResult(result, collapsed, plainTheme, {})), /^✓ Fetched \(text\/html\) 2\.0KB \[truncated\] \S/);
	});

	it("previews the content and names the saved file when expanded, without a key hint", () => {
		const drawn = rendered(
			renderWebFetchResult(result, expanded, plainTheme, {
				keyHint: () => {
					throw new Error("an expanded result must not request a key hint");
				},
			}),
		);

		assert.strictEqual(
			drawn,
			"✓ Fetched (text/html) 2.0KB [truncated]\nFirst line\nSecond line\nFull output: /tmp/pi-webfetch-1/output.txt",
		);
	});

	it("shows an image's URL instead of a preview", () => {
		const image = {
			content: [{ type: "text", text: "Fetched image" }, { type: "image" }],
			details: {
				requestedUrl: details.requestedUrl,
				finalUrl: details.finalUrl,
				format: details.format,
				status: 200,
				mime: "image/png",
				contentType: "image/png",
				bytes: 2_048,
				image: true,
			} satisfies WebFetchDetails,
		};

		assert.strictEqual(
			rendered(renderWebFetchResult(image, expanded, plainTheme, {})),
			"✓ Fetched (image/png) 2.0KB [image]\nImage URL: https://example.com/",
		);
	});

	it("draws a result stored without details", () => {
		assert.strictEqual(
			rendered(renderWebFetchResult({ content: [{ type: "text", text: "Body" }] }, expanded, plainTheme, {})),
			"✓ Fetched\nBody",
		);
	});
});
