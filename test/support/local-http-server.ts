/** A real HTTP server on the loopback interface, for tests that must exercise real sockets. */
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { Effect, type Scope } from "effect";

/** A running local server. */
export interface LocalHttpServer {
	/** Origin to request, such as `http://127.0.0.1:53124`. */
	readonly origin: string;
}

/**
 * Starts a server that is closed, with its open connections, when the scope closes.
 *
 * @param handler - Answers each request.
 */
export const localHttpServer = (
	handler: (request: IncomingMessage, response: ServerResponse) => void,
): Effect.Effect<LocalHttpServer, never, Scope.Scope> =>
	Effect.acquireRelease(
		Effect.callback<ReturnType<typeof createServer>>((resume) => {
			const server = createServer(handler);
			server.listen(0, "127.0.0.1", () => resume(Effect.succeed(server)));
		}),
		(server) =>
			Effect.callback<void>((resume) => {
				server.closeAllConnections();
				server.close(() => resume(Effect.void));
			}),
	).pipe(
		// `address()` is an `AddressInfo` for a TCP server that is listening, which this one is.
		Effect.map((server) => ({ origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}` })),
	);
