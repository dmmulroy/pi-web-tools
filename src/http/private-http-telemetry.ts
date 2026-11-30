import { Effect } from "effect";
import { HttpClient, UrlParams } from "effect/http";

/** Matches every query parameter name, so every query value is redacted. */
const EVERY_QUERY_PARAMETER: ReadonlyArray<RegExp> = [/^/];

/**
 * Keeps this process's secrets out of the telemetry of, and the requests sent by, an HTTP call.
 *
 * **When to use**
 *
 * Use around every request to a server this package does not control.
 *
 * **Details**
 *
 * Two things change for requests made inside the effect:
 *
 * - Trace context headers (`traceparent`, `b3`) are not sent, so third parties never receive
 *   this process's trace identifiers.
 * - Every query string value is recorded as `REDACTED` in span attributes and in `HttpClient`
 *   error messages. Fetched URLs can be signed, and a search endpoint can carry an API key in
 *   its query string; neither belongs in a trace file. Hosts and paths are still recorded.
 */
export const withPrivateHttpTelemetry = <A, E, R>(effect: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> =>
	effect.pipe(
		Effect.provideService(HttpClient.TracerPropagationEnabled, false),
		Effect.provideService(UrlParams.CurrentRedactedNames, EVERY_QUERY_PARAMETER),
	);
