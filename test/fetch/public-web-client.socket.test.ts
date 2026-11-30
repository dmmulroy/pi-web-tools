/**
 * `PublicWebClient` over real sockets and the platform `fetch`.
 *
 * The fake web cannot show that `fetch` itself leaves redirects alone, stops downloading an
 * oversized body, or drops the connection on interruption. These tests can, by pointing the
 * production client at a loopback server; the address guard is replaced with one that admits
 * loopback, since refusing it is exactly the guard's job.
 */
import { assert, describe, it } from "@effect/vitest";
import { Deferred, Effect, Fiber, Layer, Result } from "effect";
import { FetchHttpClient } from "effect/http";

import { PublicWebAddressGuard } from "../../src/fetch/public-web-address-guard.ts";
import { PublicWebClient, publicWebClientLayerWithoutDependencies } from "../../src/fetch/public-web-client.ts";
import { WebFetchSettings } from "../../src/fetch/web-fetch-settings.ts";
import { parsePublicHttpUrl } from "../../src/http/public-http-url.ts";
import { localHttpServer } from "../support/local-http-server.ts";

const loopbackAdmittingGuardLayer = Layer.succeed(
	PublicWebAddressGuard,
	PublicWebAddressGuard.of({ assertPublic: () => Effect.void }),
);

const clientLayer = publicWebClientLayerWithoutDependencies.pipe(
	Layer.provide([FetchHttpClient.layer, loopbackAdmittingGuardLayer]),
);

const get = (url: string) =>
	Effect.flatMap(PublicWebClient, (client) =>
		client.get({ url: Result.getOrThrow(parsePublicHttpUrl(url)), accept: "text/plain" }),
	);

describe("PublicWebClient over real sockets", () => {
	it.live("follows redirects itself, one request per hop", () =>
		Effect.gen(function* () {
			const paths: Array<string> = [];
			const server = yield* localHttpServer((request, response) => {
				paths.push(request.url ?? "");
				if (request.url === "/redirect") {
					response.writeHead(302, { location: "/final" }).end();
					return;
				}
				response.writeHead(200, { "content-type": "text/plain" }).end("ok");
			});

			const response = yield* get(`${server.origin}/redirect`).pipe(Effect.provide(clientLayer));

			assert.strictEqual(response.finalUrl, `${server.origin}/final`);
			assert.strictEqual(new TextDecoder().decode(response.body), "ok");
			assert.deepStrictEqual(paths, ["/redirect", "/final"]);
		}),
	);

	it.live("stops downloading a body that grows past the limit", () =>
		Effect.gen(function* () {
			const connectionClosed = yield* Deferred.make<void>();
			const server = yield* localHttpServer((_request, response) => {
				response.writeHead(200, { "content-type": "text/plain" });
				// Without a limit this body would never end.
				const timer = setInterval(() => response.write("x".repeat(1024)), 1);
				response.on("close", () => {
					clearInterval(timer);
					Deferred.doneUnsafe(connectionClosed, Effect.void);
				});
			});

			const error = yield* Effect.flip(get(`${server.origin}/endless`)).pipe(
				Effect.provide(clientLayer),
				Effect.provide(Layer.succeed(WebFetchSettings, { ...WebFetchSettings.defaultValue(), maxResponseBytes: 8 * 1024 })),
			);

			assert.strictEqual(error._tag === "PublicWebRequestError" && error.reason, "ResponseTooLarge");
			yield* Deferred.await(connectionClosed);
		}),
	);

	it.live("drops the connection when the caller is interrupted", () =>
		Effect.gen(function* () {
			const requestReceived = yield* Deferred.make<void>();
			const connectionClosed = yield* Deferred.make<void>();
			const server = yield* localHttpServer((_request, response) => {
				// Never answers.
				Deferred.doneUnsafe(requestReceived, Effect.void);
				response.on("close", () => Deferred.doneUnsafe(connectionClosed, Effect.void));
			});

			const fiber = yield* Effect.forkChild(get(`${server.origin}/hang`).pipe(Effect.provide(clientLayer)));
			yield* Deferred.await(requestReceived);
			yield* Fiber.interrupt(fiber);

			yield* Deferred.await(connectionClosed);
		}),
	);
});
