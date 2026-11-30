/**
 * Runs one real tool call through the production services and prints its span tree.
 *
 *   npm run trace -- webfetch https://example.com
 *   npm run trace -- webfetch '{"url":"https://example.com","format":"text"}'
 *   npm run trace -- websearch "effect typescript"
 *
 * The positional argument is the tool's `url` or `query`, or a JSON object of arguments. The
 * call goes to the real network (and, for websearch, the configured provider endpoints).
 * Telemetry is captured in process, so no collector needs to be running.
 */
import { parseArgs } from "node:util";
import { Cause, Effect, Exit, Option } from "effect";

import { executeWebFetch, webFetchToolLayer } from "../src/pi/webfetch-tool.ts";
import { executeWebSearch, webSearchToolLayer } from "../src/pi/websearch-tool.ts";
import { CapturedTelemetry, capturedTelemetryLayer } from "./in-process-telemetry.ts";
import { renderSpanTrees } from "./otlp-span-tree.ts";

const { positionals, values: flags } = parseArgs({
	allowPositionals: true,
	options: { "max-output": { type: "string", default: "600" } },
});
const [tool, input] = positionals;

const usage = "Usage: npm run trace -- <webfetch|websearch> <url|query|json-arguments> [--max-output <chars>]";

const toolArguments = (primaryField: string, raw: string): unknown =>
	raw.trim().startsWith("{") ? JSON.parse(raw) : { [primaryField]: raw };

/** Shortens tool text so the span tree stays on screen. */
const preview = (text: string): string => {
	const limit = Number.parseInt(flags["max-output"], 10);
	return text.length > limit ? `${text.slice(0, limit)}\n… (${text.length - limit} more characters)` : text;
};

const describeContent = (content: ReadonlyArray<{ readonly type: string; readonly text?: string }>): string =>
	content.map((block) => (block.text === undefined ? `[${block.type}]` : preview(block.text))).join("\n");

const selectToolCall = (): Option.Option<
	Effect.Effect<{ readonly content: ReadonlyArray<{ readonly type: string; readonly text?: string }>; readonly details: unknown }, { readonly message: string }, CapturedTelemetry>
> => {
	if (input === undefined) return Option.none();
	switch (tool) {
		case "webfetch":
			return Option.some(
				executeWebFetch(toolArguments("url", input), Option.none()).pipe(Effect.provide(webFetchToolLayer)),
			);
		case "websearch":
			return Option.some(
				executeWebSearch(toolArguments("query", input), Option.none()).pipe(Effect.provide(webSearchToolLayer)),
			);
		default:
			return Option.none();
	}
};

const toolCall = selectToolCall();
if (Option.isNone(toolCall)) {
	console.error(usage);
	process.exit(2);
}

const program = Effect.gen(function* () {
	const exit = yield* Effect.exit(toolCall.value);
	const telemetry = yield* CapturedTelemetry;
	console.log(renderSpanTrees(yield* telemetry.spans));
	console.log("");
	if (Exit.isSuccess(exit)) {
		console.log("── result ──");
		console.log(describeContent(exit.value.content));
		console.log("── details ──");
		console.log(JSON.stringify(exit.value.details, null, 2));
		return 0;
	}
	console.log("── failure ──");
	console.log(
		Option.match(Cause.findErrorOption(exit.cause), {
			onNone: () => Cause.pretty(exit.cause),
			onSome: (failure) => `${failure.message}\n\n${JSON.stringify(failure, null, 2)}`,
		}),
	);
	return 1;
});

// The captured telemetry layer is provided last, so it replaces the tool layer's own telemetry.
process.exitCode = await Effect.runPromise(program.pipe(Effect.provide(capturedTelemetryLayer)));
