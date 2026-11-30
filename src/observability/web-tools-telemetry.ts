import { Config, Effect, Layer, Logger, Option } from "effect";
import { FetchHttpClient, type HttpClient } from "effect/http";
import { OtlpExporter, OtlpLogger, OtlpSerialization, OtlpTracer } from "effect/observability";

/**
 * Environment variable that names the OTLP/HTTP collector to export traces and logs to, such as
 * `http://127.0.0.1:4318`. Telemetry is off when it is unset or blank.
 */
export const OTLP_ENDPOINT_ENVIRONMENT_VARIABLE = "PI_WEB_TOOLS_OTLP_ENDPOINT";

/** `service.name` every span and log record from this package is exported under. */
export const WEB_TOOLS_TELEMETRY_SERVICE_NAME = "pi-web-tools";

const withoutTrailingSlash = (url: string): string => url.replace(/\/+$/, "");

/**
 * Layer that silences logging and leaves tracing off.
 *
 * **Details**
 *
 * Effect's default logger writes to the console, which would draw over Pi's terminal UI, so the
 * tools run with no logger unless a collector is configured. The provided `OtlpExporter.Flusher`
 * has nothing to flush.
 */
export const webToolsTelemetryDisabledLayer: Layer.Layer<OtlpExporter.Flusher> = Layer.merge(
	Logger.layer([]),
	OtlpExporter.layerFlusher,
);

/**
 * Creates the layer that exports every span and log record to an OTLP/HTTP collector as JSON.
 *
 * **When to use**
 *
 * Use with the `HttpClient` the exporter should send through: `FetchHttpClient.layer` for a
 * real collector, or an in-process client that captures the export bodies for tests and tools.
 *
 * **Details**
 *
 * Spans are flushed every second, when the layer's scope closes, and on demand through the
 * provided `OtlpExporter.Flusher`. The OTLP logger replaces
 * the console logger rather than joining it. Export failures are swallowed by the exporter, so
 * an unreachable collector never fails a tool call.
 *
 * @param baseUrl - Collector base URL; `/v1/traces` and `/v1/logs` are appended to it.
 */
export const webToolsTelemetryOtlpLayer = (
	baseUrl: string,
): Layer.Layer<OtlpExporter.Flusher, never, HttpClient.HttpClient> => {
	const resource = { serviceName: WEB_TOOLS_TELEMETRY_SERVICE_NAME };
	const collector = withoutTrailingSlash(baseUrl);
	return Layer.mergeAll(
		OtlpTracer.layer({ url: `${collector}/v1/traces`, resource, exportInterval: "1 second" }),
		OtlpLogger.layer({ url: `${collector}/v1/logs`, resource, exportInterval: "1 second", mergeWithExisting: false }),
	).pipe(Layer.provide(OtlpSerialization.layerJson));
};

/**
 * Layer that exports traces and logs to the collector named by `PI_WEB_TOOLS_OTLP_ENDPOINT`, and
 * otherwise silences logging.
 *
 * **Details**
 *
 * Start a local collector with `npm run trace:collect`, then launch Pi with the variable set to
 * the URL it prints. See `docs/debugging-with-traces.md`.
 */
export const webToolsTelemetryLayer: Layer.Layer<OtlpExporter.Flusher> = Layer.unwrap(
	Effect.gen(function* () {
		const configured = yield* Config.option(Config.String(OTLP_ENDPOINT_ENVIRONMENT_VARIABLE));
		const endpoint = Option.filter(Option.map(configured, (value) => value.trim()), (value) => value !== "");
		return Option.match(endpoint, {
			onNone: () => webToolsTelemetryDisabledLayer,
			onSome: (baseUrl) => webToolsTelemetryOtlpLayer(baseUrl).pipe(Layer.provide(FetchHttpClient.layer)),
		});
	}).pipe(
		// A string variable cannot be malformed; a provider failure only means telemetry stays off.
		Effect.catchTag("ConfigError", () => Effect.succeed(webToolsTelemetryDisabledLayer)),
	),
);
