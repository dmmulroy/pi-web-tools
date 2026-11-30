import { assert, describe, it } from "@effect/vitest";
import { Context, Data, Effect, Layer, Ref } from "effect";

import { piToolRunner } from "../../src/pi/pi-tool-runner.ts";

class Counter extends Context.Service<Counter, { readonly next: Effect.Effect<number> }>()("test/Counter") {}

class ExampleFailure extends Data.TaggedError("ExampleFailure")<{ readonly message: string }> {}

const runOptions = (signal?: AbortSignal) => ({
	signal,
	cancelledMessage: "Example cancelled",
	defectMessage: "Example failed unexpectedly",
});

const rejectionMessage = async (promise: Promise<unknown>): Promise<string> => {
	try {
		await promise;
	} catch (error) {
		return error instanceof Error ? error.message : `not an Error: ${String(error)}`;
	}
	return "did not reject";
};

/** A counter layer that records how many times it was built and whether it was released. */
const observedCounterLayer = () => {
	const observed = { builds: 0, released: false };
	const layer = Layer.effect(
		Counter,
		Effect.gen(function* () {
			observed.builds += 1;
			yield* Effect.addFinalizer(() => Effect.sync(() => void (observed.released = true)));
			const count = yield* Ref.make(0);
			return { next: Ref.updateAndGet(count, (value) => value + 1) };
		}),
	);
	return { layer, observed };
};

const nextCount = Effect.flatMap(Counter, (counter) => counter.next);

describe("piToolRunner", () => {
	it("builds its services once, on first use, and keeps their state across calls", async () => {
		const { layer, observed } = observedCounterLayer();
		const runner = piToolRunner(layer, { memoMap: Layer.makeMemoMapUnsafe() });
		assert.strictEqual(observed.builds, 0);

		assert.strictEqual(await runner.run(nextCount, runOptions()), 1);
		assert.strictEqual(await runner.run(nextCount, runOptions()), 2);

		assert.strictEqual(observed.builds, 1);
		await runner.dispose();
	});

	it("rejects with a typed failure's own message", async () => {
		const runner = piToolRunner(Layer.empty, { memoMap: Layer.makeMemoMapUnsafe() });

		const message = await rejectionMessage(
			runner.run(Effect.fail(new ExampleFailure({ message: "The page moved. Use the new URL." })), runOptions()),
		);

		assert.strictEqual(message, "The page moved. Use the new URL.");
		await runner.dispose();
	});

	it("rejects with the defect message, never the defect's own text, when the effect dies", async () => {
		const runner = piToolRunner(Layer.empty, { memoMap: Layer.makeMemoMapUnsafe() });

		const message = await rejectionMessage(
			runner.run(Effect.die(new Error("internal detail with secret-token")), runOptions()),
		);

		assert.strictEqual(message, "Example failed unexpectedly");
		await runner.dispose();
	});

	it("interrupts the effect and rejects with the cancelled message when the signal aborts", async () => {
		const runner = piToolRunner(Layer.empty, { memoMap: Layer.makeMemoMapUnsafe() });
		const controller = new AbortController();
		let interrupted = false;
		const started = Promise.withResolvers<void>();
		const neverEnding = Effect.sync(() => started.resolve()).pipe(
			Effect.andThen(Effect.never),
			Effect.onInterrupt(() => Effect.sync(() => void (interrupted = true))),
		);

		const pending = rejectionMessage(runner.run(neverEnding, runOptions(controller.signal)));
		await started.promise;
		controller.abort();

		assert.strictEqual(await pending, "Example cancelled");
		assert.isTrue(interrupted);
		await runner.dispose();
	});

	it("rejects at once when the signal is already aborted", async () => {
		const runner = piToolRunner(Layer.empty, { memoMap: Layer.makeMemoMapUnsafe() });
		let ran = false;

		const message = await rejectionMessage(
			runner.run(
				Effect.sync(() => void (ran = true)),
				runOptions(AbortSignal.abort()),
			),
		);

		assert.strictEqual(message, "Example cancelled");
		assert.isFalse(ran);
		await runner.dispose();
	});

	it("fails every call with the layer's error message when the services cannot be built", async () => {
		let builds = 0;
		const brokenLayer = Layer.effect(
			Counter,
			Effect.suspend(() => {
				builds += 1;
				return Effect.fail(new ExampleFailure({ message: "EXAMPLE_ENDPOINT is required. Set it, then restart." }));
			}),
		);
		const runner = piToolRunner(brokenLayer, { memoMap: Layer.makeMemoMapUnsafe() });

		assert.strictEqual(await rejectionMessage(runner.run(nextCount, runOptions())), "EXAMPLE_ENDPOINT is required. Set it, then restart.");
		assert.strictEqual(await rejectionMessage(runner.run(nextCount, runOptions())), "EXAMPLE_ENDPOINT is required. Set it, then restart.");
		assert.strictEqual(builds, 1);
		await runner.dispose();
	});

	it("releases its services on dispose, and tolerates a second dispose", async () => {
		const { layer, observed } = observedCounterLayer();
		const runner = piToolRunner(layer, { memoMap: Layer.makeMemoMapUnsafe() });
		await runner.run(nextCount, runOptions());

		await runner.dispose();
		await runner.dispose();

		assert.isTrue(observed.released);
	});

	it("builds a layer shared by two runners once, and releases it only when both are disposed", async () => {
		const { layer, observed } = observedCounterLayer();
		const memoMap = Layer.makeMemoMapUnsafe();
		const first = piToolRunner(layer, { memoMap });
		const second = piToolRunner(layer, { memoMap });

		assert.strictEqual(await first.run(nextCount, runOptions()), 1);
		assert.strictEqual(await second.run(nextCount, runOptions()), 2);
		assert.strictEqual(observed.builds, 1);

		await first.dispose();
		assert.isFalse(observed.released);
		assert.strictEqual(await second.run(nextCount, runOptions()), 3);
		await second.dispose();
		assert.isTrue(observed.released);
	});
});
