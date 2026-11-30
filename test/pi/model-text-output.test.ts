import { DEFAULT_MAX_BYTES, DEFAULT_MAX_LINES } from "@earendil-works/pi-coding-agent";
import { assert, describe, it } from "@effect/vitest";
import { Arbitrary, Effect, Option, Schema } from "effect";

import { fitTextToModelOutputLimits } from "../../src/pi/model-text-output.ts";
import { inMemoryToolOutputStoreLayer, SavedToolOutputs } from "../support/in-memory-tool-output-store.ts";

const fit = (output: string) =>
	fitTextToModelOutputLimits(output, { directoryPrefix: "pi-example-", fileName: "output.txt" });

const savedFiles = Effect.flatMap(SavedToolOutputs, (saved) => saved.all);

const byteLength = (text: string): number => new TextEncoder().encode(text).byteLength;

/** Lines of ordinary prose, short enough that both limits are reachable. */
const Lines = Arbitrary.array(
	Arbitrary.schema(Schema.String.check(Schema.isPattern(/^[A-Za-z0-9 ,.]{0,60}$/))),
	{ maxLength: 40 },
);

describe("fitTextToModelOutputLimits", () => {
	it.effect("cuts text with too many lines, says what was omitted, and saves all of it", () =>
		Effect.gen(function* () {
			const output = Array.from({ length: DEFAULT_MAX_LINES + 500 }, (_, index) => `line ${index + 1}`).join("\n");

			const fitted = yield* fit(output);

			assert.isTrue(fitted.truncated);
			assert.deepStrictEqual(fitted.fullOutputPath, Option.some("/tmp/pi-example-1/output.txt"));
			assert.isTrue(fitted.text.startsWith("line 1\nline 2\n"));
			assert.match(
				fitted.text,
				/\n\n\[Output truncated: showing 2000 of 2500 lines \(.+ of .+\)\. 500 lines \(.+\) omitted\. Full output saved to: \/tmp\/pi-example-1\/output\.txt\]$/,
			);
			assert.deepStrictEqual(yield* savedFiles, [
				{ directoryPrefix: "pi-example-", fileName: "output.txt", content: output, path: "/tmp/pi-example-1/output.txt" },
			]);
		}).pipe(Effect.provide(inMemoryToolOutputStoreLayer)),
	);

	it.effect("cuts text with too many bytes at a line boundary", () =>
		Effect.gen(function* () {
			const line = "x".repeat(1_000);
			const output = Array.from({ length: 200 }, () => line).join("\n");

			const fitted = yield* fit(output);

			assert.isTrue(fitted.truncated);
			const kept = fitted.text.split("\n\n[Output truncated")[0] ?? "";
			assert.isAtMost(byteLength(kept), DEFAULT_MAX_BYTES);
			assert.isTrue(kept.split("\n").every((keptLine) => keptLine === line));
		}).pipe(Effect.provide(inMemoryToolOutputStoreLayer)),
	);

	it.effect.prop("returns text within the limits unchanged and saves nothing", [Lines], ([lines]) =>
		Effect.gen(function* () {
			const output = lines.join("\n");

			const fitted = yield* fit(output);

			assert.deepStrictEqual(fitted, { text: output, truncated: false, fullOutputPath: Option.none() });
			assert.deepStrictEqual(yield* savedFiles, []);
		}).pipe(Effect.provide(inMemoryToolOutputStoreLayer)),
	);

	it.effect.prop(
		"keeps a prefix of long text within the limits and saves the original, whatever its shape",
		{
			lines: Lines,
			repeats: Schema.Int.check(Schema.isBetween({ minimum: 60, maximum: 120 })),
			lineLength: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 400 })),
		},
		({ lines, repeats, lineLength }) =>
			Effect.gen(function* () {
				// At least 60 * 41 = 2,460 lines, so the line limit is always exceeded.
				const block = [...lines, "y".repeat(lineLength)].join("\n");
				const output = Array.from({ length: repeats }, () => block).join("\n") + "\n".repeat(DEFAULT_MAX_LINES);

				const fitted = yield* fit(output);

				assert.isTrue(fitted.truncated);
				const kept = fitted.text.slice(0, fitted.text.lastIndexOf("\n\n[Output truncated"));
				assert.isTrue(output.startsWith(kept));
				assert.isAtMost(byteLength(kept), DEFAULT_MAX_BYTES);
				assert.isAtMost(kept.split("\n").length, DEFAULT_MAX_LINES);
				assert.deepStrictEqual(
					(yield* savedFiles).map((file) => file.content),
					[output],
				);
			}).pipe(Effect.provide(inMemoryToolOutputStoreLayer)),
	);
});
