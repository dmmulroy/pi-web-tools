import { assert, describe, it } from "@effect/vitest";
import { Effect, Schema } from "effect";
import { HttpClientRequest, HttpClientResponse } from "effect/http";

import { readBoundedResponseBody } from "../../src/http/bounded-response-body.ts";
import { ByteChunks } from "../support/arbitraries.ts";
import { chunkedResponse } from "../support/fake-web.ts";

const request = HttpClientRequest.get("https://example.com/");

const responseOf = (web: Response) => HttpClientResponse.fromWeb(request, web);

const totalBytes = (chunks: ReadonlyArray<Uint8Array>): number =>
	chunks.reduce((total, chunk) => total + chunk.byteLength, 0);

const concatenated = (chunks: ReadonlyArray<Uint8Array>): Array<number> => chunks.flatMap((chunk) => [...chunk]);

describe("readBoundedResponseBody", () => {
	it.effect("refuses a declared Content-Length above the limit without reading the body", () =>
		Effect.gen(function* () {
			let bodyWasRead = false;
			const web = new Response(
				new ReadableStream({
					pull(controller) {
						bodyWasRead = true;
						controller.close();
					},
				}),
				{ headers: { "content-length": "100" } },
			);

			const error = yield* Effect.flip(readBoundedResponseBody(responseOf(web), 5));

			assert.strictEqual(error._tag === "ResponseBodyTooLargeError" && error.reason, "DeclaredTooLarge");
			assert.strictEqual(error._tag === "ResponseBodyTooLargeError" && error.maxBytes, 5);
			assert.isFalse(bodyWasRead);
		}),
	);

	it.effect("stops reading a streamed body once it passes the limit", () =>
		Effect.gen(function* () {
			const chunks = [Uint8Array.of(1, 2, 3), Uint8Array.of(4, 5, 6), Uint8Array.of(7, 8, 9)];
			let chunksPulled = 0;
			let cancelled = false;
			const web = new Response(
				new ReadableStream<Uint8Array>({
					pull(controller) {
						const chunk = chunks[chunksPulled];
						chunksPulled += 1;
						if (chunk === undefined) controller.close();
						else controller.enqueue(chunk);
					},
					cancel() {
						cancelled = true;
					},
				}),
			);

			const error = yield* Effect.flip(readBoundedResponseBody(responseOf(web), 5));

			assert.strictEqual(error._tag === "ResponseBodyTooLargeError" && error.reason, "BodyTooLarge");
			// The second chunk crosses the limit; the source is cancelled rather than drained.
			assert.isTrue(cancelled);
		}),
	);

	it.effect("ignores a malformed Content-Length and measures the body itself", () =>
		Effect.gen(function* () {
			const web = new Response("ok", { headers: { "content-length": "not-a-number" } });
			const body = yield* readBoundedResponseBody(responseOf(web), 5);
			assert.strictEqual(new TextDecoder().decode(body), "ok");
		}),
	);

	it.effect.prop(
		"returns exactly the bytes sent when they fit, however they are chunked",
		[ByteChunks],
		([chunks]) =>
			Effect.gen(function* () {
				const body = yield* readBoundedResponseBody(responseOf(chunkedResponse(chunks)), totalBytes(chunks));
				assert.deepStrictEqual([...body], concatenated(chunks));
			}),
	);

	it.effect.prop(
		"fails with BodyTooLarge whenever the body is longer than the limit",
		{ chunks: ByteChunks, shortfall: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 64 })) },
		({ chunks, shortfall }) =>
			Effect.gen(function* () {
				const total = totalBytes(chunks);
				if (total === 0) return;
				const limit = Math.max(0, total - shortfall);
				const error = yield* Effect.flip(readBoundedResponseBody(responseOf(chunkedResponse(chunks)), limit));
				assert.strictEqual(error._tag, "ResponseBodyTooLargeError");
			}),
	);
});
