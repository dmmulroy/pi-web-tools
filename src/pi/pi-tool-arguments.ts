import { Data, Effect, type JsonSchema, Schema, SchemaIssue } from "effect";

/** Typed failure raised when the arguments of a tool call do not match the tool's parameters. */
export class ToolArgumentsInvalidError extends Data.TaggedError("ToolArgumentsInvalidError")<{
	/** Tool whose arguments were rejected, such as `webfetch`. */
	readonly operation: string;
	/** Classified reason: the arguments do not match the tool's parameter schema or value rules. */
	readonly reason: "ArgumentsInvalid";
	/** Searchable description naming each rejected field, ending with what to do next; safe to show the model. */
	readonly message: string;
}> {}

/**
 * Builds the error for tool arguments that were rejected.
 *
 * @param tool - Tool name, such as `webfetch`.
 * @param problems - One clause per rejected field, such as `url: URL cannot be empty`.
 */
export const toolArgumentsInvalid = (tool: string, problems: ReadonlyArray<string>): ToolArgumentsInvalidError =>
	new ToolArgumentsInvalidError({
		operation: tool,
		reason: "ArgumentsInvalid",
		message: `Invalid ${tool} arguments: ${problems.join("; ")}. Fix the arguments and call ${tool} again.`,
	});

/** Words schema issues without echoing the rejected values, which may hold credentials. */
const formatIssues = SchemaIssue.makeFormatterStandardSchemaV1({
	leafHook: (issue) => {
		switch (issue._tag) {
			case "UnexpectedKey":
				return "Unknown field";
			case "MissingKey":
				return "Required field is missing";
			default:
				return SchemaIssue.defaultLeafHook(issue);
		}
	},
});

/**
 * Derives the JSON Schema that Pi advertises to the model for a tool's parameters.
 *
 * **Details**
 *
 * Pi validates tool arguments against this schema before `execute` runs. Effect marks objects
 * as open with `additionalProperties: true`; the key is dropped because some model providers
 * reject it, and unknown fields are refused when the arguments are decoded instead.
 *
 * @param parameters - Struct schema of the tool's arguments; field descriptions become the
 *   descriptions the model reads.
 */
export const toolParametersJsonSchema = (parameters: Schema.Top): JsonSchema.JsonSchema => {
	const { additionalProperties: _open, ...schema } = Schema.toJsonSchemaDocument(parameters).schema;
	return schema;
};

/**
 * Creates the decoder for one tool's raw arguments.
 *
 * **When to use**
 *
 * Use once per tool, at module level, and call the result inside `execute`.
 *
 * **Details**
 *
 * Unknown fields are rejected, and every problem is reported at once. Messages name the field
 * and what was expected, never the value received.
 *
 * @param tool - Tool name used in error messages, such as `webfetch`.
 * @param parameters - Struct schema of the tool's arguments.
 * @returns A function from raw arguments to decoded arguments that fails with
 *   `ToolArgumentsInvalidError`.
 */
export const toolArgumentsDecoder = <S extends Schema.Decoder<unknown>>(tool: string, parameters: S) => {
	const decode = Schema.decodeUnknownEffect(parameters, { onExcessProperty: "error", errors: "all" });
	return (rawArguments: unknown): Effect.Effect<S["Type"], ToolArgumentsInvalidError> =>
		decode(rawArguments).pipe(
			Effect.catchTag("SchemaError", (error) =>
				Effect.fail(
					toolArgumentsInvalid(
						tool,
						formatIssues(error.issue).issues.map((issue) =>
							issue.path === undefined || issue.path.length === 0
								? issue.message
								: `${issue.path.map(String).join(".")}: ${issue.message}`,
						),
					),
				),
			),
		);
};
