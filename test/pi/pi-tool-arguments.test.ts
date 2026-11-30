import { assert, describe, it } from "@effect/vitest";
import { Effect, Schema } from "effect";

import { toolArgumentsDecoder, toolArgumentsInvalid, toolParametersJsonSchema } from "../../src/pi/pi-tool-arguments.ts";
import { Credential } from "../support/arbitraries.ts";

const ExampleParameters = Schema.Struct({
	url: Schema.String.annotate({ description: "Where to go." }),
	format: Schema.optionalKey(Schema.Literals(["markdown", "text"]).annotate({ description: "How to return it." })),
	timeout: Schema.optionalKey(Schema.Finite.annotate({ description: "Seconds to wait." })),
});

const decodeExample = toolArgumentsDecoder("example", ExampleParameters);

const rejection = (rawArguments: unknown) => Effect.map(Effect.flip(decodeExample(rawArguments)), (error) => error.message);

describe("toolParametersJsonSchema", () => {
	it("advertises the fields, their descriptions, enums, and which are required", () => {
		assert.deepStrictEqual(toolParametersJsonSchema(ExampleParameters), {
			type: "object",
			properties: {
				url: { type: "string", description: "Where to go." },
				format: { type: "string", enum: ["markdown", "text"], description: "How to return it." },
				timeout: { type: "number", description: "Seconds to wait." },
			},
			required: ["url"],
		});
	});
});

describe("toolArgumentsDecoder", () => {
	it.effect("returns the decoded arguments, leaving absent optional fields absent", () =>
		Effect.gen(function* () {
			assert.deepStrictEqual(yield* decodeExample({ url: "https://example.com", timeout: 5 }), {
				url: "https://example.com",
				timeout: 5,
			});
		}),
	);

	it.effect("names every rejected field at once and tells the model what to do", () =>
		Effect.gen(function* () {
			assert.strictEqual(
				yield* rejection({ format: "pdf", timeout: "30", depth: "auto" }),
				'Invalid example arguments: depth: Unknown field; url: Required field is missing; format: Expected "markdown" | "text"; timeout: Expected number. Fix the arguments and call example again.',
			);
		}),
	);

	it.effect("rejects arguments that are not an object, and non-finite numbers", () =>
		Effect.gen(function* () {
			assert.include(yield* rejection("https://example.com"), "Invalid example arguments: Expected object");
			assert.include(yield* rejection(null), "Invalid example arguments:");
			assert.include(yield* rejection({ url: "x", timeout: Number.POSITIVE_INFINITY }), "timeout: Expected a finite number");
		}),
	);

	it.effect.prop(
		"never repeats a rejected value, which may be a credential, in its message",
		{ secret: Credential, field: Schema.Literals(["url", "format", "timeout", "unknownField"]) },
		({ secret, field }) =>
			Effect.gen(function* () {
				const wrongTypeOrValue = field === "url" ? { url: [secret] } : { url: "https://example.com", [field]: { token: secret } };
				assert.notInclude(yield* rejection(wrongTypeOrValue), secret);
			}),
	);
});

describe("toolArgumentsInvalid", () => {
	it("builds the same message shape for value rules the schema cannot express", () => {
		const error = toolArgumentsInvalid("webfetch", ["url: URL cannot be empty"]);

		assert.strictEqual(error.operation, "webfetch");
		assert.strictEqual(error.reason, "ArgumentsInvalid");
		assert.strictEqual(
			error.message,
			"Invalid webfetch arguments: url: URL cannot be empty. Fix the arguments and call webfetch again.",
		);
	});
});
