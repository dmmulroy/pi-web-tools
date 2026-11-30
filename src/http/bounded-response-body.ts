import { Data, Effect, Option, Stream } from "effect";
import { Headers, type HttpClientError, type HttpClientResponse } from "effect/http";

/**
 * Typed failure raised when a response body is larger than the caller's limit.
 *
 * **Details**
 *
 * `DeclaredTooLarge` means the `Content-Length` header already exceeded the limit, so no body was
 * read. `BodyTooLarge` means reading stopped once the received bytes passed the limit.
 */
export class ResponseBodyTooLargeError extends Data.TaggedError("ResponseBodyTooLargeError")<{
	/** Operation that failed. */
	readonly operation: "readBoundedResponseBody";
	/** Whether the declared length or the received bytes exceeded the limit. */
	readonly reason: "DeclaredTooLarge" | "BodyTooLarge";
	/** The limit that was exceeded, in bytes. */
	readonly maxBytes: number;
	/** Searchable description of the failure, ending with what to do next. */
	readonly message: string;
}> {}

const tooLarge = (reason: ResponseBodyTooLargeError["reason"], maxBytes: number): ResponseBodyTooLargeError =>
	new ResponseBodyTooLargeError({
		operation: "readBoundedResponseBody",
		reason,
		maxBytes,
		message: `Response body is larger than the ${maxBytes}-byte limit. Request a smaller resource.`,
	});

/** Chunks received so far; `chunks` is appended in place while the fold owns it. */
interface ReceivedBody {
	readonly chunks: Array<Uint8Array>;
	readonly bytes: number;
}

const declaredContentLength = (response: HttpClientResponse.HttpClientResponse): Option.Option<number> =>
	Headers.get(response.headers, "content-length").pipe(
		Option.map((value) => Number.parseInt(value, 10)),
		Option.filter(Number.isFinite),
	);

/**
 * Reads a whole response body into memory, refusing bodies larger than `maxBytes`.
 *
 * **When to use**
 *
 * Use for every response from a server this package does not control, so a large or endless
 * body cannot exhaust memory.
 *
 * **Details**
 *
 * A `Content-Length` above the limit fails before any byte is read. Otherwise the body is
 * streamed, and reading stops at the first chunk that takes the total past the limit. The limit
 * applies to the bytes the HTTP client delivers, which are already decompressed.
 *
 * @param response - A response whose body has not been read.
 * @param maxBytes - Largest accepted body, in bytes.
 * @returns The body bytes, or fails with `ResponseBodyTooLargeError`, or with `HttpClientError`
 *   when the connection breaks while reading.
 */
export const readBoundedResponseBody = Effect.fnUntraced(function* (
	response: HttpClientResponse.HttpClientResponse,
	maxBytes: number,
): Effect.fn.Return<Uint8Array, ResponseBodyTooLargeError | HttpClientError.HttpClientError> {
	const declared = declaredContentLength(response);
	if (Option.isSome(declared) && declared.value > maxBytes) {
		return yield* tooLarge("DeclaredTooLarge", maxBytes);
	}
	const received = yield* Stream.runFoldEffect(
		response.stream,
		(): ReceivedBody => ({ chunks: [], bytes: 0 }),
		(state, chunk) => {
			const bytes = state.bytes + chunk.byteLength;
			if (bytes > maxBytes) return Effect.fail(tooLarge("BodyTooLarge", maxBytes));
			state.chunks.push(chunk);
			return Effect.succeed({ chunks: state.chunks, bytes });
		},
	);
	const body = new Uint8Array(received.bytes);
	let offset = 0;
	for (const chunk of received.chunks) {
		body.set(chunk, offset);
		offset += chunk.byteLength;
	}
	return body;
});
