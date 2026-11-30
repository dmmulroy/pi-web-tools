import { Context, Data, Effect, Layer, Option, Predicate, Result } from "effect";
import { FetchHttpClient, Headers, HttpClient, HttpClientRequest, type HttpClientResponse } from "effect/http";

import { readBoundedResponseBody } from "../http/bounded-response-body.ts";
import { withPrivateHttpTelemetry } from "../http/private-http-telemetry.ts";
import { type PublicHttpUrl, publicHttpUrlFromUrl } from "../http/public-http-url.ts";
import { httpStatusHint } from "./http-status-hints.ts";
import {
	PublicWebAddressBlockedError,
	PublicWebAddressGuard,
	publicWebAddressGuardLayer,
} from "./public-web-address-guard.ts";
import { WebFetchSettings } from "./web-fetch-settings.ts";

/** A `GET` for one public web resource. */
export interface PublicWebRequest {
	/** Resource to fetch. */
	readonly url: PublicHttpUrl;
	/** `Accept` header value that ranks the representations the caller can use. */
	readonly accept: string;
}

/** A successful (2xx) response with its whole body in memory. */
export interface PublicWebResponse {
	/** URL the caller asked for. */
	readonly requestedUrl: PublicHttpUrl;
	/** URL that answered, after redirects. */
	readonly finalUrl: PublicHttpUrl;
	/** HTTP status, always 200 through 299. */
	readonly status: number;
	/** Response headers, with lower-cased names. */
	readonly headers: Headers.Headers;
	/** The complete body, at most `WebFetchSettings.maxResponseBytes` long. */
	readonly body: Uint8Array;
}

/**
 * Classified reason a public web request produced no usable response.
 *
 * **Details**
 *
 * `TransportFailed` means no response arrived: DNS, connection, or TLS failed. The `Redirect*`
 * reasons mean a redirect could not be followed: it had no `Location`, an unparseable one, one
 * that leaves HTTP(S), one that carries credentials, or the chain was longer than
 * `WebFetchSettings.maxRedirects`. `StatusRejected` means the site answered outside 2xx.
 * `ResponseTooLarge` means the body is larger than `WebFetchSettings.maxResponseBytes`.
 */
export type PublicWebRequestFailureReason =
	| "TransportFailed"
	| "RedirectLocationMissing"
	| "RedirectLocationInvalid"
	| "RedirectProtocolUnsupported"
	| "RedirectCredentialsUnsupported"
	| "RedirectLimitExceeded"
	| "StatusRejected"
	| "ResponseTooLarge";

/** Typed failure raised when a public web request produced no usable response. */
export class PublicWebRequestError extends Data.TaggedError("PublicWebRequestError")<{
	/** Operation that failed. */
	readonly operation: "getPublicWeb";
	/** Classified reason no usable response was produced. */
	readonly reason: PublicWebRequestFailureReason;
	/** HTTP status the site answered with; none when it did not answer. */
	readonly status: Option.Option<number>;
	/** Searchable description of the failure, ending with what to do next; safe to show the model. */
	readonly message: string;
	/** Underlying client error; none unless the transport or body read failed. */
	readonly cause: Option.Option<unknown>;
}> {}

/** Every failure a public web request can produce. */
export type PublicWebClientError = PublicWebRequestError | PublicWebAddressBlockedError;

const requestFailed = (
	reason: PublicWebRequestFailureReason,
	message: string,
	context: { readonly status?: number; readonly cause?: unknown } = {},
): PublicWebRequestError =>
	new PublicWebRequestError({
		operation: "getPublicWeb",
		reason,
		status: Option.fromNullishOr(context.status),
		message,
		cause: Option.fromNullishOr(context.cause),
	});

/**
 * Finds the platform error code behind a failed `fetch`, such as `ENOTFOUND` or `ECONNREFUSED`.
 *
 * **Details**
 *
 * `fetch` rejects with a `TypeError` whose `cause` is the socket or DNS error. The code is a
 * fixed platform identifier, so it is safe to show; the error message is not used because it
 * can repeat request details.
 */
const transportFailureCode = (cause: unknown, depth = 0): Option.Option<string> => {
	if (depth > 4 || !Predicate.isObject(cause)) return Option.none();
	if ("code" in cause && Predicate.isString(cause.code) && /^[A-Z][A-Z0-9_]+$/.test(cause.code)) {
		return Option.some(cause.code);
	}
	return "cause" in cause ? transportFailureCode(cause.cause, depth + 1) : Option.none();
};

const megabytes = (bytes: number): number => Math.floor(bytes / (1024 * 1024));

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

const isCloudflareChallenge = (response: HttpClientResponse.HttpClientResponse): boolean =>
	response.status === 403 && Option.contains(Headers.get(response.headers, "cf-mitigated"), "challenge");

/** Service interface of {@link PublicWebClient}. */
export interface IPublicWebClient {
	/**
	 * Fetches one public web resource, following redirects, and returns its whole body.
	 *
	 * **Details**
	 *
	 * Every URL in the redirect chain is checked by `PublicWebAddressGuard` before it is
	 * requested. A Cloudflare challenge (`403` with `cf-mitigated: challenge`) is retried once
	 * with the fallback `User-Agent`. Interrupting the effect aborts the request.
	 *
	 * @returns The response, or fails with `PublicWebAddressBlockedError` when any URL in the
	 *   chain is not on the public internet, or with `PublicWebRequestError` for transport,
	 *   redirect, status, and size failures.
	 */
	readonly get: (request: PublicWebRequest) => Effect.Effect<PublicWebResponse, PublicWebClientError>;
}

/** Service that performs bounded, SSRF-guarded `GET` requests against the public web. */
export class PublicWebClient extends Context.Service<PublicWebClient, IPublicWebClient>()(
	"pi-web-tools/PublicWebClient",
) {}

/**
 * Constructs the public web client over the contextual `HttpClient`.
 *
 * **Gotchas**
 *
 * Redirects are followed here, hop by hop, so the client underneath must not follow them
 * itself. Each request provides `FetchHttpClient.RequestInit` with `redirect: "manual"` for the
 * fetch-based client; a different `HttpClient` must be configured the same way.
 *
 * @returns The client; constructing it never fails.
 */
export const makePublicWebClient = Effect.gen(function* () {
	const settings = yield* WebFetchSettings;
	const guard = yield* PublicWebAddressGuard;

	const assertHopAllowed = (request: HttpClientRequest.HttpClientRequest) =>
		Effect.gen(function* () {
			const url = HttpClientRequest.toUrl(request);
			if (Option.isNone(url)) {
				return yield* requestFailed(
					"RedirectLocationInvalid",
					"Redirect response had an invalid Location header. The site is misconfigured; use another URL.",
				);
			}
			const publicUrl = publicHttpUrlFromUrl(url.value);
			if (Result.isFailure(publicUrl)) {
				return yield* publicUrl.failure === "CredentialsUnsupported"
					? requestFailed(
							"RedirectCredentialsUnsupported",
							"Redirected to a URL with credentials, which webfetch never sends. Use another URL.",
						)
					: requestFailed(
							"RedirectProtocolUnsupported",
							`Redirected to an unsupported protocol (${url.value.protocol.replace(/:$/, "")}). webfetch only follows http and https; use another URL.`,
						);
			}
			yield* guard.assertPublic(url.value);
		});

	const http = (yield* HttpClient.HttpClient).pipe(
		// `transform` wraps the send of every hop because it sits beneath `followRedirects`.
		HttpClient.transform((send, request) => Effect.andThen(assertHopAllowed(request), send)),
		HttpClient.followRedirects(settings.maxRedirects),
		HttpClient.withScope,
	);

	const send = (request: PublicWebRequest, userAgent: string) =>
		http.get(request.url, {
			headers: { "user-agent": userAgent, accept: request.accept, "accept-language": "en-US,en;q=0.9" },
		});

	const unfollowedRedirect = (response: HttpClientResponse.HttpClientResponse): PublicWebRequestError => {
		const location = Headers.get(response.headers, "location");
		if (Option.isNone(location)) {
			return requestFailed(
				"RedirectLocationMissing",
				"Redirect response was missing a Location header. The site is misconfigured; use another URL.",
				{ status: response.status },
			);
		}
		if (!URL.canParse(location.value, response.request.url)) {
			return requestFailed(
				"RedirectLocationInvalid",
				"Redirect response had an invalid Location header. The site is misconfigured; use another URL.",
				{ status: response.status },
			);
		}
		return requestFailed(
			"RedirectLimitExceeded",
			`Too many redirects while fetching URL (more than ${settings.maxRedirects}). The site may be redirecting in a loop; use another URL.`,
			{ status: response.status },
		);
	};

	return PublicWebClient.of({
		get: Effect.fn("PublicWebClient.get")(
			function* (request: PublicWebRequest) {
				const first = yield* send(request, settings.userAgent);
				const response = isCloudflareChallenge(first) ? yield* send(request, settings.fallbackUserAgent) : first;
				yield* Effect.annotateCurrentSpan({
					"http.response.status_code": response.status,
					"pi_web_tools.fallback_user_agent": response !== first,
				});

				if (REDIRECT_STATUSES.has(response.status)) return yield* unfollowedRedirect(response);

				// Every hop passed `assertHopAllowed`, so the last requested URL is a public HTTP URL.
				const finalUrl = Option.flatMap(HttpClientRequest.toUrl(response.request), (url) =>
					Result.getSuccess(publicHttpUrlFromUrl(url)),
				);
				if (Option.isNone(finalUrl)) {
					return yield* requestFailed(
						"RedirectLocationInvalid",
						"Redirect response had an invalid Location header. The site is misconfigured; use another URL.",
						{ status: response.status },
					);
				}

				if (response.status < 200 || response.status >= 300) {
					const hint = Option.getOrElse(
						httpStatusHint(response.status, finalUrl.value),
						() => "The site rejected the request; use another source.",
					);
					return yield* requestFailed("StatusRejected", `Request failed (HTTP ${response.status}). ${hint}`, {
						status: response.status,
					});
				}

				const body = yield* readBoundedResponseBody(response, settings.maxResponseBytes);
				yield* Effect.annotateCurrentSpan({ "http.response.body.size": body.byteLength });
				return {
					requestedUrl: request.url,
					finalUrl: finalUrl.value,
					status: response.status,
					headers: response.headers,
					body,
				} satisfies PublicWebResponse;
			},
			Effect.catchTags({
				PublicWebRequestError: (error) => Effect.fail(error),
				PublicWebAddressBlockedError: (error) => Effect.fail(error),
				ResponseBodyTooLargeError: (error) =>
					Effect.fail(
						requestFailed(
							"ResponseTooLarge",
							`Response too large (exceeds ${megabytes(error.maxBytes)}MB limit). Fetch a smaller or more specific resource.`,
						),
					),
				HttpClientError: (error) =>
					Effect.fail(
						requestFailed(
							"TransportFailed",
							`Request failed before the site answered${Option.match(transportFailureCode(error.cause), {
								onNone: () => "",
								onSome: (code) => ` (${code})`,
							})}. Check the URL, or use websearch to find a working one.`,
							{ cause: error },
						),
					),
			}),
			// The client follows redirects itself, one guarded hop at a time.
			Effect.provideService(FetchHttpClient.RequestInit, { redirect: "manual" }),
			withPrivateHttpTelemetry,
			// Closing the scope aborts every hop's connection, including bodies that were never read.
			Effect.scoped,
		),
	});
});

/** Layer that provides the public web client without selecting an HTTP client or address guard. */
export const publicWebClientLayerWithoutDependencies = Layer.effect(PublicWebClient, makePublicWebClient);

/** Layer that provides the public web client over `fetch` and the operating system's resolver. */
export const publicWebClientLayer = publicWebClientLayerWithoutDependencies.pipe(
	Layer.provide([FetchHttpClient.layer, publicWebAddressGuardLayer]),
);
