import { Cause, type Effect, Exit, type Layer, ManagedRuntime, Option } from "effect";

/** What a failure must carry to cross into Pi: text that is safe and useful for the model to read. */
export interface ModelFacingFailure {
	/** What failed, why, and what to do next. */
	readonly message: string;
}

/** How one tool call is run and how its non-typed outcomes are worded. */
export interface PiToolRunOptions {
	/** Pi's abort signal for the call; aborting it interrupts the effect. */
	readonly signal: AbortSignal | undefined;
	/** Message reported when the call was cancelled, such as `Web fetch cancelled`. */
	readonly cancelledMessage: string;
	/** Message reported when the call hit a bug rather than an expected failure. */
	readonly defectMessage: string;
}

/** Runs a tool's effects against one long-lived set of services. */
export interface PiToolRunner<R> {
	/**
	 * Runs one tool call to completion.
	 *
	 * @returns The effect's success value.
	 * @throws {Error} With the typed failure's `message` when the effect or the service layer
	 *   fails, with `cancelledMessage` when `signal` aborts, and with `defectMessage` on a defect.
	 *   Pi reports a thrown error to the model as a failed tool call.
	 */
	readonly run: <A, E extends ModelFacingFailure>(
		effect: Effect.Effect<A, E, R>,
		options: PiToolRunOptions,
	) => Promise<A>;
	/** Releases the services; safe to call more than once. */
	readonly dispose: () => Promise<void>;
}

const describeFailure = (cause: Cause.Cause<ModelFacingFailure>, options: PiToolRunOptions): string => {
	if (Cause.hasInterruptsOnly(cause)) return options.cancelledMessage;
	return Option.match(Cause.findErrorOption(cause), {
		onNone: () => options.defectMessage,
		onSome: (failure) => failure.message,
	});
};

/**
 * Creates the bridge between Pi's Promise-based tool API and a tool's Effect services.
 *
 * **Details**
 *
 * The services are built on the first call and kept until `dispose`, so state such as search
 * provider cooldowns lasts for the extension's lifetime. A layer that fails to build, such as
 * one that reads missing configuration, is not rebuilt: every call fails with its error message
 * until the extension is reloaded. Runners that share a `memoMap` build shared layers once.
 *
 * @param layer - Everything the tool's effects require.
 * @param options - `memoMap` shared with the extension's other runners.
 */
export const piToolRunner = <R, LayerError extends ModelFacingFailure>(
	layer: Layer.Layer<R, LayerError>,
	options: { readonly memoMap: Layer.MemoMap },
): PiToolRunner<R> => {
	const runtime = ManagedRuntime.make(layer, { memoMap: options.memoMap });
	return {
		run: async (effect, runOptions) => {
			// An effect runs synchronously up to its first asynchronous step before `signal` is
			// consulted, so a call that was cancelled before it started is refused here.
			if (runOptions.signal?.aborted === true) throw new Error(runOptions.cancelledMessage);
			const exit = await runtime.runPromiseExit(effect, { signal: runOptions.signal });
			if (Exit.isSuccess(exit)) return exit.value;
			throw new Error(describeFailure(exit.cause, runOptions));
		},
		dispose: () => runtime.dispose(),
	};
};
