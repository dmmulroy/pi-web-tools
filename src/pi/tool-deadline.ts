import { Data, Duration, Effect } from "effect";

/** Typed failure raised when a tool call ran longer than its time limit and was abandoned. */
export class ToolDeadlineExceededError extends Data.TaggedError("ToolDeadlineExceededError")<{
	/** Tool whose call was abandoned, such as `webfetch`. */
	readonly operation: string;
	/** Classified reason: the call was still running at its time limit. */
	readonly reason: "DeadlineExceeded";
	/** The time limit that passed. */
	readonly timeout: Duration.Duration;
	/** Searchable description of the failure, ending with what to do next; safe to show the model. */
	readonly message: string;
}> {}

/**
 * Bounds a tool call by a time limit.
 *
 * **Details**
 *
 * A call still running at the limit is interrupted, which aborts its requests and releases its
 * resources, and then fails with `ToolDeadlineExceededError`.
 *
 * @param deadline - `operation` is the tool name; `timeout` is the limit; `message` words the
 *   failure from the limit in whole seconds.
 */
export const withToolDeadline = (deadline: {
	readonly operation: string;
	readonly timeout: Duration.Duration;
	readonly message: (seconds: number) => string;
}): (<A, E, R>(effect: Effect.Effect<A, E, R>) => Effect.Effect<A, E | ToolDeadlineExceededError, R>) =>
	Effect.timeoutOrElse({
		duration: deadline.timeout,
		orElse: () =>
			Effect.fail(
				new ToolDeadlineExceededError({
					operation: deadline.operation,
					reason: "DeadlineExceeded",
					timeout: deadline.timeout,
					message: deadline.message(Math.ceil(Duration.toSeconds(deadline.timeout))),
				}),
			),
	});
