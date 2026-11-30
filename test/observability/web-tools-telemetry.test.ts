import { assert, describe, it } from "@effect/vitest";
import { Deferred, Effect, Layer, Logger, Option } from "effect";

import {
	webToolsTelemetryDisabledLayer,
	webToolsTelemetryLayer,
} from "../../src/observability/web-tools-telemetry.ts";
import { executeWebFetch } from "../../src/pi/webfetch-tool.ts";
import { executeWebSearch } from "../../src/pi/websearch-tool.ts";
import { CapturedTelemetry, capturedTelemetryLayer } from "../../tools/in-process-telemetry.ts";
import type { RecordedSpan } from "../../tools/otlp-span-tree.ts";
import { environmentLayer } from "../support/environment.ts";
import { redirectResponse, textResponse } from "../support/fake-web.ts";
import { localHttpServer } from "../support/local-http-server.ts";
import { jsonResponse, PROVIDER_ENDPOINTS } from "../support/search-fixtures.ts";
import { webFetchToolTestLayer, webSearchToolTestLayer } from "../support/test-layers.ts";

/** Span names as an indented outline, children in start order. */
const outline = (spans: ReadonlyArray<RecordedSpan>): Array<string> => {
	const lines: Array<string> = [];
	const visit = (parent: Option.Option<string>, depth: number): void => {
		const children = spans
			.filter((span) => Option.getOrNull(span.parentSpanId) === Option.getOrNull(parent))
			.sort((left, right) => (left.startNanos < right.startNanos ? -1 : 1));
		for (const child of children) {
			lines.push(`${"  ".repeat(depth)}${child.name}`);
			visit(Option.some(child.spanId), depth + 1);
		}
	};
	visit(Option.none(), 0);
	return lines;
};

const capturedSpans = Effect.flatMap(CapturedTelemetry, (telemetry) => telemetry.spans);

describe("tool call traces", () => {
	it.live("a webfetch call is one trace that shows every redirect hop and its address check", () =>
		Effect.gen(function* () {
			yield* executeWebFetch({ url: "https://example.com/start", format: "text" }, Option.none());

			const spans = yield* capturedSpans;
			assert.deepStrictEqual(outline(spans), [
				"WebFetchTool.execute",
				"  PageFetcher.fetch",
				"    PublicWebClient.get",
				"      PublicWebAddressGuard.assertPublic",
				"      GET",
				"      PublicWebAddressGuard.assertPublic",
				"      GET",
				"    PageFetcher.convertText",
				"  fitTextToModelOutputLimits",
			]);
			assert.lengthOf(new Set(spans.map((span) => span.traceId)), 1);
			const get = spans.find((span) => span.name === "PublicWebClient.get");
			assert.strictEqual(get?.attributes.get("http.response.status_code"), "200");
			assert.strictEqual(get?.attributes.get("http.response.body.size"), "7");
		}).pipe(
			Effect.provide(
				webFetchToolTestLayer((request) =>
					request.url.endsWith("/start") ? redirectResponse("/final") : textResponse("arrived"),
				),
			),
			Effect.provide(capturedTelemetryLayer),
		),
	);

	it.live("a failed websearch call records the failure on the span that raised it and on its ancestors", () =>
		Effect.gen(function* () {
			yield* Effect.exit(executeWebSearch({ query: "effect" }, Option.none()));

			const spans = yield* capturedSpans;
			assert.deepStrictEqual(outline(spans), [
				"WebSearchTool.execute",
				"  WebSearcher.search",
				"    ExaSearchBackend.search",
				"      SearchProviderMcpClient.callTool",
				"        POST",
			]);
			const failed = spans.filter((span) => Option.isSome(span.error)).map((span) => span.name);
			assert.includeMembers(failed, ["WebSearchTool.execute", "WebSearcher.search", "SearchProviderMcpClient.callTool"]);
			const root = spans.find((span) => span.name === "WebSearchTool.execute");
			assert.match(Option.getOrElse(root?.error ?? Option.none(), () => ""), /^Exa \(402\): Payment required/);
			// The query text is user content; only its length is recorded.
			assert.strictEqual(root?.attributes.get("websearch.query_length"), "6");
			assert.isFalse([...(root?.attributes.values() ?? [])].includes("effect"));
		}).pipe(
			Effect.provide(
				webSearchToolTestLayer(() => jsonResponse({ error: { message: "Payment required." } }, { status: 402 }), {
					PI_WEB_TOOLS_EXA_ENDPOINT: PROVIDER_ENDPOINTS.exa,
				}),
			),
			Effect.provide(capturedTelemetryLayer),
		),
	);
});

describe("secrets in traces", () => {
	const everythingRecorded = (spans: ReadonlyArray<RecordedSpan>): string =>
		spans
			.map((span) => `${span.name} ${[...span.attributes].join(" ")} ${Option.getOrElse(span.error, () => "")}`)
			.join("\n");

	it.live("a fetched URL's query values are redacted in every span, while its host and path stay readable", () =>
		Effect.gen(function* () {
			yield* Effect.exit(
				executeWebFetch({ url: "https://example.com/report.pdf?X-Signature=s3cr3t-signature&page=2" }, Option.none()),
			);

			const recorded = everythingRecorded(yield* capturedSpans);
			assert.notInclude(recorded, "s3cr3t-signature");
			assert.include(recorded, "https://example.com/report.pdf?X-Signature=REDACTED&page=REDACTED");
		}).pipe(
			Effect.provide(webFetchToolTestLayer(() => textResponse("gone", { status: 404 }))),
			Effect.provide(capturedTelemetryLayer),
		),
	);

	it.live("an API key is never recorded, whether it is configured as a key or inside the endpoint URL", () =>
		Effect.gen(function* () {
			yield* Effect.exit(executeWebSearch({ query: "effect" }, Option.none()));

			const recorded = everythingRecorded(yield* capturedSpans);
			assert.notInclude(recorded, "key-in-url");
			assert.notInclude(recorded, "key-in-header");
			assert.include(recorded, "https://mcp.exa.example/mcp?exaApiKey=REDACTED");
		}).pipe(
			Effect.provide(
				webSearchToolTestLayer(() => textResponse("denied", { status: 500 }), {
					PI_WEB_TOOLS_EXA_ENDPOINT: `${PROVIDER_ENDPOINTS.exa}?exaApiKey=key-in-url`,
					PI_WEB_TOOLS_EXA_API_KEY: "key-in-header",
				}),
			),
			Effect.provide(capturedTelemetryLayer),
		),
	);
});

describe("webToolsTelemetryLayer", () => {
	it.effect("runs without any logger when no collector is configured, so nothing is written over Pi's UI", () =>
		Effect.gen(function* () {
			const loggers = yield* Logger.CurrentLoggers;
			assert.strictEqual(loggers.size, 0);
		}).pipe(Effect.provide(webToolsTelemetryLayer.pipe(Layer.provide(environmentLayer({}))))),
	);

	it.effect("treats a blank collector variable as unset", () =>
		Effect.gen(function* () {
			assert.strictEqual((yield* Logger.CurrentLoggers).size, 0);
		}).pipe(
			Effect.provide(webToolsTelemetryLayer.pipe(Layer.provide(environmentLayer({ PI_WEB_TOOLS_OTLP_ENDPOINT: "  " })))),
		),
	);

	it.effect("the disabled layer has no logger", () =>
		Effect.gen(function* () {
			assert.strictEqual((yield* Logger.CurrentLoggers).size, 0);
		}).pipe(Effect.provide(webToolsTelemetryDisabledLayer)),
	);

	it.live("exports spans as OTLP/JSON to the configured collector when its scope closes", () =>
		Effect.gen(function* () {
			const exported = yield* Deferred.make<{ readonly path: string; readonly body: string }>();
			const collector = yield* localHttpServer((request, response) => {
				const chunks: Array<Buffer> = [];
				request.on("data", (chunk: Buffer) => chunks.push(chunk));
				request.on("end", () => {
					response.writeHead(200, { "content-type": "application/json" }).end("{}");
					if (request.url === "/v1/traces") {
						Deferred.doneUnsafe(
							exported,
							Effect.succeed({ path: request.url, body: Buffer.concat(chunks).toString("utf8") }),
						);
					}
				});
			});

			yield* Effect.void.pipe(
				Effect.withSpan("traced-operation", { attributes: { "example.answer": 42 } }),
				// A trailing slash on the configured URL must not produce `//v1/traces`.
				Effect.provide(
					webToolsTelemetryLayer.pipe(
						Layer.provide(environmentLayer({ PI_WEB_TOOLS_OTLP_ENDPOINT: `${collector.origin}/` })),
					),
				),
			);

			const { path, body } = yield* Deferred.await(exported);
			assert.strictEqual(path, "/v1/traces");
			assert.include(body, '"traced-operation"');
			assert.include(body, '"pi-web-tools"');
		}),
	);
});
