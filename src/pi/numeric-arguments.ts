/** An inclusive integer range a numeric tool argument is clamped to. */
export interface IntegerRange {
	/** Smallest accepted value. */
	readonly min: number;
	/** Largest accepted value. */
	readonly max: number;
}

/**
 * Rounds a finite number to the nearest integer and clamps it to an inclusive range.
 *
 * **When to use**
 *
 * Use for numeric tool arguments, where a model's slightly-off value (`0`, `7.5`, `1000`) is
 * better corrected than rejected.
 *
 * @param value - A finite number; the tool's argument schema has already rejected `NaN` and
 *   infinities.
 */
export const clampToIntegerRange = (value: number, range: IntegerRange): number =>
	Math.max(range.min, Math.min(range.max, Math.round(value)));
