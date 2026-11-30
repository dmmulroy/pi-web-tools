import { formatSize, type ToolDefinition } from "@earendil-works/pi-coding-agent";
import { Duration, Effect, type JsonSchema, Layer, Option, Result, Schema } from "effect";
import { Base64 } from "effect/encoding";

import { type FetchedPage, PageFetcher, pageFetcherLayer } from "../fetch/page-fetcher.ts";
import { WEB_FETCH_FORMATS, WebFetchSettings } from "../fetch/web-fetch-settings.ts";
import { describePublicHttpUrlRejection, parsePublicHttpUrl } from "../http/public-http-url.ts";
import { webToolsTelemetryLayer } from "../observability/web-tools-telemetry.ts";
import { fitTextToModelOutputLimits } from "./model-text-output.ts";
import { clampToIntegerRange, type IntegerRange } from "./numeric-arguments.ts";
import { toolArgumentsDecoder, toolArgumentsInvalid } from "./pi-tool-arguments.ts";
import type { PiToolRunner } from "./pi-tool-runner.ts";
import { withToolDeadline } from "./tool-deadline.ts";
import { ToolOutputStore, toolOutputStoreLayer } from "./tool-output-store.ts";
import { WEB_FETCH_TOOL_NAME, webFetchToolDefinition } from "./webfetch-tool-definition.ts";

/** The name, renderers, and JSON Schema live in the Effect-free `webfetch-tool-definition.ts`. */
export {
	renderWebFetchCall,
	renderWebFetchResult,
	WEB_FETCH_TOOL_NAME,
	webFetchParametersJsonSchema,
} from "./webfetch-tool-definition.ts";

/** Seconds a `webfetch` call may be given through its `timeout` argument. */
export const WEB_FETCH_TIMEOUT_SECONDS: IntegerRange = { min: 1, max: 120 };

/**
 * Effect Schema of `webfetch`'s arguments, which calls are decoded with.
 *
 * **Details**
 *
 * Pi advertises the plain-data `webFetchParametersJsonSchema` instead, so registering the tool
 * loads no Effect; `test/pi/webfetch-tool.test.ts` checks that the two agree.
 */
export const WebFetchParameters = Schema.Struct({
	url: Schema.String.annotate({ description: "The http:// or https:// URL to fetch." }),
	format: Schema.optionalKey(
		Schema.Literals(WEB_FETCH_FORMATS).annotate({
			description: "Return format. Defaults to the web-tools fetch default format setting.",
		}),
	),
	timeout: Schema.optionalKey(
		Schema.Finite.annotate({
			description: "Optional timeout in seconds. Overrides the web-tools fetch timeout setting.",
		}),
	),
});

const decodeWebFetchArguments = toolArgumentsDecoder(WEB_FETCH_TOOL_NAME, WebFetchParameters);

const WebFetchDetails = Schema.Struct({
	requestedUrl: Schema.String,
	finalUrl: Schema.String,
	format: Schema.Literals(WEB_FETCH_FORMATS),
	status: Schema.Number,
	mime: Schema.String,
	contentType: Schema.String,
	charset: Schema.OptionFromOptionalKey(Schema.String),
	decoder: Schema.OptionFromOptionalKey(Schema.String),
	bytes: Schema.Number,
	image: Schema.OptionFromOptionalKey(Schema.Boolean),
	truncated: Schema.OptionFromOptionalKey(Schema.Boolean),
	fullOutputPath: Schema.OptionFromOptionalKey(Schema.String),
});
const encodeWebFetchDetails = Schema.encodeSync(WebFetchDetails);

/**
 * Structured details Pi stores with a `webfetch` result and passes back to `renderResult`.
 *
 * **Details**
 *
 * `status` is `0` and `mime` is empty in the progress update sent before the response arrives.
 * `charset`, `decoder`, `truncated`, and `fullOutputPath` are present for text results only;
 * `image` is present, and `true`, for image results only.
 */
export type WebFetchDetails = typeof WebFetchDetails.Encoded;

type WebFetchToolResult = Awaited<ReturnType<ToolDefinition<JsonSchema.JsonSchema, WebFetchDetails>["execute"]>>;

/** Callback Pi supplies to show progress while a call runs; none when the host shows no progress. */
type WebFetchProgress = Option.Option<(update: WebFetchToolResult) => void>;

const toToolResult = Effect.fnUntraced(function* (page: FetchedPage) {
	const common = {
		requestedUrl: page.requestedUrl,
		finalUrl: page.finalUrl,
		format: page.format,
		status: page.status,
		mime: page.mime,
		contentType: page.contentType,
		bytes: page.bytes,
	};
	if (page._tag === "Image") {
		return {
			content: [
				{
					type: "text",
					text: `Fetched image from ${page.finalUrl} (${page.mime || "image"}, ${formatSize(page.bytes)})`,
				},
				{ type: "image", data: Base64.encode(page.data), mimeType: page.mime },
			],
			details: encodeWebFetchDetails({
				...common,
				charset: Option.none(),
				decoder: Option.none(),
				image: Option.some(true),
				truncated: Option.none(),
				fullOutputPath: Option.none(),
			}),
		} satisfies WebFetchToolResult;
	}
	const output = yield* fitTextToModelOutputLimits(page.text, {
		directoryPrefix: "pi-webfetch-",
		fileName: "output.txt",
	});
	return {
		content: [{ type: "text", text: output.text }],
		details: encodeWebFetchDetails({
			...common,
			charset: page.charset,
			decoder: Option.some(page.decoder),
			image: Option.none(),
			truncated: Option.some(output.truncated),
			fullOutputPath: output.fullOutputPath,
		}),
	} satisfies WebFetchToolResult;
});

/**
 * Runs one `webfetch` call: decodes its arguments, fetches the page, and shapes the result for Pi.
 *
 * **Details**
 *
 * `timeout` is rounded and clamped to `WEB_FETCH_TIMEOUT_SECONDS`; the whole call, including
 * conversion and saving truncated output, is bounded by it.
 *
 * @param rawArguments - Arguments exactly as the model wrote them.
 * @param onProgress - Receives one update, sent before the request starts.
 * @returns The Pi tool result, or fails with `ToolArgumentsInvalidError`, a `PageFetchError`,
 *   `ToolOutputStoreError`, or `ToolDeadlineExceededError`. Requires `PageFetcher` and
 *   `ToolOutputStore`.
 */
export const executeWebFetch = Effect.fn("WebFetchTool.execute")(function* (
	rawArguments: unknown,
	onProgress: WebFetchProgress,
) {
	const settings = yield* WebFetchSettings;
	const args = yield* decodeWebFetchArguments(rawArguments);
	const url = parsePublicHttpUrl(args.url);
	if (Result.isFailure(url)) {
		return yield* toolArgumentsInvalid(WEB_FETCH_TOOL_NAME, [`url: ${describePublicHttpUrlRejection(url.failure)}`]);
	}
	const format = args.format ?? settings.defaultFormat;
	const timeout =
		args.timeout === undefined
			? settings.defaultTimeout
			: Duration.seconds(clampToIntegerRange(args.timeout, WEB_FETCH_TIMEOUT_SECONDS));
	yield* Effect.annotateCurrentSpan({
		"webfetch.format": format,
		"webfetch.timeout_seconds": Duration.toSeconds(timeout),
	});

	if (Option.isSome(onProgress)) {
		onProgress.value({
			content: [{ type: "text", text: `Fetching ${url.success}...` }],
			details: {
				requestedUrl: url.success,
				finalUrl: url.success,
				format,
				status: 0,
				mime: "",
				contentType: "",
				bytes: 0,
			},
		});
	}

	const fetcher = yield* PageFetcher;
	return yield* fetcher.fetch({ url: url.success, format }).pipe(
		Effect.flatMap(toToolResult),
		withToolDeadline({
			operation: WEB_FETCH_TOOL_NAME,
			timeout,
			message: (seconds) =>
				`Web fetch timed out after ${seconds}s. The site did not answer in time; retry with a larger timeout (up to ${WEB_FETCH_TIMEOUT_SECONDS.max}), or use another source.`,
		}),
	);
});

/** Every service a `webfetch` call requires. */
export type WebFetchToolServices = PageFetcher | ToolOutputStore;

/** Layer that provides everything `webfetch` needs in production, with telemetry. */
export const webFetchToolLayer: Layer.Layer<WebFetchToolServices> = Layer.mergeAll(
	pageFetcherLayer,
	toolOutputStoreLayer,
).pipe(Layer.provideMerge(webToolsTelemetryLayer));

/**
 * Creates the `webfetch` tool definition, running calls on `runner`.
 *
 * @param runner - Runs the tool's effects; its owner disposes it.
 */
export const webFetchTool = (
	runner: PiToolRunner<WebFetchToolServices>,
): ToolDefinition<JsonSchema.JsonSchema, WebFetchDetails> =>
	webFetchToolDefinition((_toolCallId, rawArguments, signal, onUpdate) =>
		runner.run(executeWebFetch(rawArguments, Option.fromNullishOr(onUpdate)), {
			signal,
			cancelledMessage: "Web fetch cancelled",
			defectMessage: "Web fetch failed unexpectedly. This is a bug in pi-web-tools; use another source for now.",
		}),
	);
