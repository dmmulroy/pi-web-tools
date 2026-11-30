import { assert, describe, it } from "@effect/vitest";
import { Schema } from "effect";

import { clampToIntegerRange } from "../../src/pi/numeric-arguments.ts";

const Bound = Schema.Int.check(Schema.isBetween({ minimum: -1_000, maximum: 1_000 }));

describe("clampToIntegerRange", () => {
	it("rounds to the nearest integer and clamps to the range", () => {
		const range = { min: 1, max: 120 };
		assert.strictEqual(clampToIntegerRange(0, range), 1);
		assert.strictEqual(clampToIntegerRange(999, range), 120);
		assert.strictEqual(clampToIntegerRange(29.5, range), 30);
		assert.strictEqual(clampToIntegerRange(29.4, range), 29);
		assert.strictEqual(clampToIntegerRange(-5, range), 1);
	});

	it.prop(
		"always returns an integer inside the range",
		{ value: Schema.Finite, a: Bound, b: Bound },
		({ value, a, b }) => {
			const range = { min: Math.min(a, b), max: Math.max(a, b) };
			const clamped = clampToIntegerRange(value, range);
			assert.isTrue(Number.isInteger(clamped));
			assert.isAtLeast(clamped, range.min);
			assert.isAtMost(clamped, range.max);
		},
	);

	it.prop("leaves an integer already inside the range unchanged", { a: Bound, b: Bound, c: Bound }, ({ a, b, c }) => {
		const [min, value, max] = [a, b, c].sort((left, right) => left - right);
		if (min === undefined || value === undefined || max === undefined) return;
		assert.strictEqual(clampToIntegerRange(value, { min, max }), value);
	});

	it.prop(
		"is monotonic: a larger input never clamps to a smaller output",
		{ x: Schema.Finite, y: Schema.Finite },
		({ x, y }) => {
			const range = { min: 1, max: 120 };
			const [low, high] = x <= y ? [x, y] : [y, x];
			assert.isAtMost(clampToIntegerRange(low, range), clampToIntegerRange(high, range));
		},
	);
});
