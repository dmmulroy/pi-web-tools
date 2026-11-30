import { assert, describe, it } from "@effect/vitest";
import { Option, Schema } from "effect";

import { readCallPreview } from "../../src/pi/render.ts";

const fields = { url: "string", query: "string", maxResults: "number" } as const;

/** The Effect Schema decoding `readCallPreview` replaced, as the renderers used it. */
const decodeWithSchema = Schema.decodeUnknownOption(
	Schema.Struct({
		url: Schema.optionalKey(Schema.String),
		query: Schema.optionalKey(Schema.String),
		maxResults: Schema.optionalKey(Schema.Number),
	}),
);

const viaSchema = (rawArguments: unknown): ReadonlyMap<string, unknown> =>
	new Map(Object.entries(Option.getOrElse(decodeWithSchema(rawArguments), () => ({}))));

/** A field value of any of the types a model might write, or a missing key. */
const AnyValue = Schema.Union([Schema.String, Schema.Number, Schema.Boolean, Schema.Null, Schema.Array(Schema.String)]);

/** Tool arguments as they may stand while the model writes them. */
const PartialArguments = Schema.Union([
	Schema.Struct({
		url: Schema.optionalKey(AnyValue),
		query: Schema.optionalKey(AnyValue),
		maxResults: Schema.optionalKey(AnyValue),
		other: Schema.optionalKey(AnyValue),
	}),
	AnyValue,
]);

describe("readCallPreview", () => {
	it.prop("reads what Schema.decodeUnknownOption of an optional-key Struct reads", [PartialArguments], ([rawArguments]) => {
		assert.deepStrictEqual(readCallPreview(rawArguments, fields), viaSchema(rawArguments));
	});

	it("matches the Schema on the edge cases a property test rarely generates", () => {
		const inherited = Object.create({ url: 5 });
		const inheritedString = Object.create({ url: "https://example.com/" });
		const nullPrototype = Object.assign(Object.create(null), { url: "x" });
		for (const rawArguments of [undefined, [], () => 1, { url: undefined }, { maxResults: Number.NaN }, new Date(), inherited, inheritedString, nullPrototype]) {
			assert.deepStrictEqual(readCallPreview(rawArguments, fields), viaSchema(rawArguments));
		}
	});
});
