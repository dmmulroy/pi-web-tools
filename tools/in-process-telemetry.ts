/**
 * Captures the package's OTLP exports in memory instead of sending them to a collector.
 *
 * The production telemetry layer runs unchanged; only its `HttpClient` is replaced, so the
 * captured spans are exactly what a real collector would receive.
 */
import { Context, Effect, Layer, Option, Ref } from "effect";
import { HttpClient, HttpClientResponse } from "effect/http";
import { OtlpExporter } from "effect/observability";

import { webToolsTelemetryOtlpLayer } from "../src/observability/web-tools-telemetry.ts";
import { type RecordedSpan, recordedSpansFromOtlpExport } from "./otlp-span-tree.ts";

/** Service interface of {@link CapturedTelemetry}. */
export interface ICapturedTelemetry {
	/** Flushes the exporters, then returns every span finished so far, in export order. */
	readonly spans: Effect.Effect<ReadonlyArray<RecordedSpan>>;
}

/** Service that exposes the spans the tools exported during this process. */
export class CapturedTelemetry extends Context.Service<CapturedTelemetry, ICapturedTelemetry>()(
	"pi-web-tools/tools/CapturedTelemetry",
) {}

/** Base URL the captured exporter is pointed at; nothing listens there. */
const CAPTURE_BASE_URL = "http://otlp-capture.invalid";

/**
 * Layer that turns on tracing and logging and keeps every exported span in memory.
 *
 * **Details**
 *
 * Provides the tracer and logger of `webToolsTelemetryOtlpLayer`, plus `CapturedTelemetry` to
 * read the spans back. Log exports are accepted and dropped.
 */
export const capturedTelemetryLayer: Layer.Layer<CapturedTelemetry | OtlpExporter.Flusher> = Layer.unwrap(
	Effect.gen(function* () {
		const captured = yield* Ref.make<ReadonlyArray<RecordedSpan>>([]);
		const captureClient = HttpClient.make((request) =>
			Effect.gen(function* () {
				if (request.url.endsWith("/v1/traces") && request.body._tag === "Uint8Array") {
					const body: unknown = JSON.parse(new TextDecoder().decode(request.body.body));
					const spans = Option.getOrElse(recordedSpansFromOtlpExport(body), () => []);
					yield* Ref.update(captured, (existing) => [...existing, ...spans]);
				}
				return HttpClientResponse.fromWeb(request, new Response("{}", { status: 200 }));
			}),
		);
		const telemetry = webToolsTelemetryOtlpLayer(CAPTURE_BASE_URL).pipe(
			Layer.provide(Layer.succeed(HttpClient.HttpClient, captureClient)),
		);
		const reader = Layer.effect(
			CapturedTelemetry,
			Effect.gen(function* () {
				const flusher = yield* OtlpExporter.Flusher;
				return CapturedTelemetry.of({ spans: Effect.andThen(flusher.flush, Ref.get(captured)) });
			}),
		);
		return Layer.provideMerge(reader, telemetry);
	}),
);
