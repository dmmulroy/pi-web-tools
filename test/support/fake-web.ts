/**
 * An in-process stand-in for the internet: every request the code under test sends through
 * `HttpClient` is answered by a function, and recorded.
 *
 * The production `FetchHttpClient` runs unchanged; only its `fetch` implementation is replaced.
 * Redirect handling, body streaming, aborts, and header handling therefore run the same code
 * as production.
 */
import { Context, Effect, Layer } from "effect";
import { FetchHttpClient, type HttpClient } from "effect/http";
import { Dns } from "effect/net";

/** One request the code under test sent. */
export interface FakeWebRequest {
	readonly url: string;
	readonly method: string;
	/** Request headers, with lower-cased names. */
	readonly headers: Readonly<Record<string, string>>;
	/** Request body as text; empty for a request without one. */
	readonly body: string;
	/** The `redirect` mode `fetch` was called with; `follow` when none was given. */
	readonly redirect: string;
	/** Aborted when the code under test abandons the request. */
	readonly signal: AbortSignal;
}

/** Answers one request; throwing or rejecting plays a transport failure. */
export type FakeWebResponder = (request: FakeWebRequest) => Response | Promise<Response>;

/** Service that exposes what the code under test sent to the fake web. */
export class FakeWeb extends Context.Service<
	FakeWeb,
	{
		/** Every request sent so far, in order. */
		readonly requests: Effect.Effect<ReadonlyArray<FakeWebRequest>>;
	}
>()("pi-web-tools/test/FakeWeb") {}

const bodyText = async (body: BodyInit | null | undefined): Promise<string> => {
	if (body === null || body === undefined) return "";
	return new Response(body).text();
};

/**
 * Layer that provides an `HttpClient` whose requests are answered by `respond`, and `FakeWeb`
 * to read the requests back.
 */
export const fakeWebLayer = (respond: FakeWebResponder): Layer.Layer<FakeWeb | HttpClient.HttpClient> =>
	Layer.unwrap(
		Effect.sync(() => {
			const requests: Array<FakeWebRequest> = [];
			const fetch: typeof globalThis.fetch = async (input, init) => {
				const request: FakeWebRequest = {
					url: input instanceof Request ? input.url : String(input),
					method: init?.method ?? "GET",
					headers: Object.fromEntries(new Headers(init?.headers).entries()),
					body: await bodyText(init?.body),
					redirect: init?.redirect ?? "follow",
					signal: init?.signal ?? new AbortController().signal,
				};
				requests.push(request);
				return respond(request);
			};
			return Layer.merge(
				FetchHttpClient.layer.pipe(Layer.provide(Layer.succeed(FetchHttpClient.Fetch, fetch))),
				Layer.succeed(FakeWeb, { requests: Effect.sync(() => [...requests]) }),
			);
		}),
	);

/**
 * Layer that provides a `Dns` resolver answering from a fixed table.
 *
 * @param hosts - Addresses per host name; a name that is not listed does not resolve.
 */
export const staticDnsLayer = (hosts: Readonly<Record<string, ReadonlyArray<string>>>): Layer.Layer<Dns.Dns> =>
	Layer.orDie(Dns.layerStatic({ hosts }));

/** A public address for host names that tests treat as ordinary public sites. */
export const PUBLIC_TEST_ADDRESS = "93.184.216.34";

/** Builds a text response. */
export const textResponse = (
	body: string,
	init: { readonly status?: number; readonly headers?: Record<string, string> } = {},
): Response =>
	new Response(body, { status: init.status ?? 200, headers: { "content-type": "text/plain", ...init.headers } });

/** Builds a redirect response to `location`. */
export const redirectResponse = (location: string, status = 302): Response =>
	new Response(null, { status, headers: { location } });

/** Builds a response whose body arrives as the given chunks, without a `Content-Length`. */
export const chunkedResponse = (
	chunks: ReadonlyArray<Uint8Array>,
	headers: Record<string, string> = { "content-type": "text/plain" },
): Response =>
	new Response(
		new ReadableStream<Uint8Array>({
			start(controller) {
				for (const chunk of chunks) controller.enqueue(chunk);
				controller.close();
			},
		}),
		{ status: 200, headers },
	);

/**
 * Answers successive requests with successive responders; the last one answers every request
 * after that.
 */
export const respondInSequence = (first: FakeWebResponder, ...rest: ReadonlyArray<FakeWebResponder>): FakeWebResponder => {
	const responders = [first, ...rest];
	let calls = 0;
	return (request) => {
		const responder = responders[Math.min(calls, responders.length - 1)] ?? first;
		calls += 1;
		return responder(request);
	};
};
