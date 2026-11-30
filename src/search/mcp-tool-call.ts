import { Option, Predicate, Result, Schema } from "effect";

/**
 * The MCP `tools/call` exchange, as the search providers speak it over one HTTP POST.
 *
 * Providers answer with either a JSON body or a `text/event-stream` body whose `data:` events
 * are JSON-RPC messages. This module encodes the request and decodes both response forms; it
 * knows nothing about search.
 */

/** JSON-RPC request body of an MCP `tools/call`. */
export interface McpToolCallRequest {
	readonly jsonrpc: "2.0";
	readonly id: 1;
	readonly method: "tools/call";
	readonly params: {
		/** Name of the tool on the server, such as `web_search_exa`. */
		readonly name: string;
		/** Arguments the tool is called with. */
		readonly arguments: Readonly<Record<string, Schema.Json>>;
	};
}

/**
 * Builds the JSON-RPC request body that calls one MCP tool.
 *
 * @param name - Name of the tool on the server.
 * @param toolArguments - Arguments the tool is called with.
 */
export const mcpToolCallRequest = (
	name: string,
	toolArguments: Readonly<Record<string, Schema.Json>>,
): McpToolCallRequest => ({
	jsonrpc: "2.0",
	id: 1,
	method: "tools/call",
	params: { name, arguments: toolArguments },
});

/** What an MCP server answered a `tools/call` with. */
export type McpToolCallOutcome =
	| {
			/** The server rejected the call with a JSON-RPC error. */
			readonly _tag: "RpcError";
			/** The server's explanation, trimmed and length-limited; none when it gave none. */
			readonly message: Option.Option<string>;
	  }
	| {
			/** The tool ran and reported failure (`isError: true`). */
			readonly _tag: "ToolError";
	  }
	| {
			/** The tool ran and returned content. */
			readonly _tag: "ToolResult";
			/** Trimmed, non-empty text blocks of the result, in order. */
			readonly texts: ReadonlyArray<string>;
			/** The result's `structuredContent`, not yet checked against any shape. */
			readonly structuredContent: Option.Option<unknown>;
	  };

/**
 * Classified reason a response body is not a usable MCP tool call response.
 *
 * **Details**
 *
 * `InvalidJson` means the body, or every event of an event stream, is not JSON. `InvalidEnvelope`
 * means the JSON is not a JSON-RPC response object. `MissingResult` means it has neither a
 * result nor an error. `NoMessages` means an event stream carried no `data:` events.
 */
export type McpResponseInvalidReason = "InvalidJson" | "InvalidEnvelope" | "MissingResult" | "NoMessages";

/** Longest provider explanation kept, so a hostile or broken server cannot flood the model. */
const MAX_RPC_ERROR_MESSAGE_CHARS = 600;

const McpEnvelope = Schema.Struct({
	error: Schema.optionalKey(Schema.NullOr(Schema.Struct({ message: Schema.optionalKey(Schema.Unknown) }))),
	result: Schema.optionalKey(
		Schema.NullOr(
			Schema.Struct({
				isError: Schema.optionalKey(Schema.NullOr(Schema.Boolean)),
				content: Schema.optionalKey(Schema.NullOr(Schema.Array(Schema.Unknown))),
				structuredContent: Schema.optionalKey(Schema.Unknown),
			}),
		),
	),
});
const decodeMcpEnvelope = Schema.decodeUnknownOption(McpEnvelope);

const McpTextBlock = Schema.Struct({ type: Schema.Literal("text"), text: Schema.String });
const decodeMcpTextBlock = Schema.decodeUnknownOption(McpTextBlock);

const decodeJson = Schema.decodeOption(Schema.fromJsonString(Schema.Unknown));

const rpcErrorMessage = (message: unknown): Option.Option<string> =>
	Option.liftPredicate(message, Predicate.isString).pipe(
		Option.map((text) => text.trim().slice(0, MAX_RPC_ERROR_MESSAGE_CHARS)),
		Option.filter((text) => text !== ""),
	);

const outcomeOfMessage = (message: unknown): Result.Result<McpToolCallOutcome, McpResponseInvalidReason> => {
	const envelope = decodeMcpEnvelope(message);
	if (Option.isNone(envelope)) return Result.fail("InvalidEnvelope");
	const { error, result } = envelope.value;
	if (error !== undefined && error !== null) {
		return Result.succeed({ _tag: "RpcError", message: rpcErrorMessage(error.message) });
	}
	if (result === undefined || result === null) return Result.fail("MissingResult");
	if (result.isError === true) return Result.succeed({ _tag: "ToolError" });
	return Result.succeed({
		_tag: "ToolResult",
		texts: (result.content ?? []).flatMap((block) =>
			Option.match(decodeMcpTextBlock(block), {
				onNone: () => [],
				onSome: ({ text }) => (text.trim() === "" ? [] : [text.trim()]),
			}),
		),
		structuredContent: Option.fromNullishOr(result.structuredContent),
	});
};

/**
 * Extracts the `data:` payloads of a server-sent event stream.
 *
 * **Details**
 *
 * Consecutive `data:` lines form one payload, joined with newlines; a blank line ends it. Other
 * fields (`event:`, `id:`, comments) are ignored.
 *
 * @param stream - The whole event stream as text.
 * @returns One string per event that carried data, in order.
 */
export const sseDataPayloads = (stream: string): ReadonlyArray<string> => {
	const payloads: Array<string> = [];
	let current: Array<string> = [];
	const endEvent = (): void => {
		const payload = current.join("\n");
		if (payload.trim() !== "") payloads.push(payload);
		current = [];
	};
	for (const line of stream.replace(/\r\n/g, "\n").split("\n")) {
		if (line.startsWith("data:")) current.push(line.slice("data:".length).trim());
		else if (line.trim() === "" && current.length > 0) endEvent();
	}
	endEvent();
	return payloads;
};

const isEventStream = (body: string, contentType: string): boolean =>
	contentType.toLowerCase().includes("text/event-stream") || /^data:/m.test(body);

/** Combines the messages of one event stream: an error wins, otherwise tool results are joined. */
const combineOutcomes = (outcomes: ReadonlyArray<McpToolCallOutcome>): Option.Option<McpToolCallOutcome> => {
	const failure = outcomes.find((outcome) => outcome._tag !== "ToolResult");
	if (failure !== undefined) return Option.some(failure);
	const results = outcomes.flatMap((outcome) => (outcome._tag === "ToolResult" ? [outcome] : []));
	if (results.length === 0) return Option.none();
	return Option.some({
		_tag: "ToolResult",
		texts: results.flatMap((result) => result.texts),
		structuredContent: Option.firstSomeOf(results.map((result) => result.structuredContent)),
	});
};

/**
 * Decodes the body of an MCP `tools/call` response, in either JSON or event-stream form.
 *
 * **Details**
 *
 * In an event stream, events that are not JSON-RPC responses (progress notifications, malformed
 * chunks) are skipped as long as at least one response is found.
 *
 * @param body - The response body as text.
 * @param contentType - The response's `Content-Type` header; empty when it had none.
 * @returns What the server answered, or the reason the body is not a usable response.
 */
export const decodeMcpToolCallResponse = (
	body: string,
	contentType: string,
): Result.Result<McpToolCallOutcome, McpResponseInvalidReason> => {
	if (!isEventStream(body, contentType)) {
		return Option.match(decodeJson(body), {
			onNone: () => Result.fail("InvalidJson"),
			onSome: outcomeOfMessage,
		});
	}

	const payloads = sseDataPayloads(body);
	if (payloads.length === 0) return Result.fail("NoMessages");
	const decoded = payloads.map((payload) =>
		Option.match(decodeJson(payload), {
			onNone: (): Result.Result<McpToolCallOutcome, McpResponseInvalidReason> => Result.fail("InvalidJson"),
			onSome: outcomeOfMessage,
		}),
	);
	const combined = combineOutcomes(decoded.flatMap((result) => (Result.isSuccess(result) ? [result.success] : [])));
	if (Option.isSome(combined)) return Result.succeed(combined.value);
	const reasons = decoded.flatMap((result) => (Result.isFailure(result) ? [result.failure] : []));
	return Result.fail(reasons.find((reason) => reason === "InvalidJson") ?? reasons[0] ?? "NoMessages");
};

/**
 * Finds a JSON-RPC error message in a response body that is not a successful tool result.
 *
 * **When to use**
 *
 * Use on the body of a non-2xx response, where providers explain failures such as rate limits
 * and how to lift them.
 *
 * @param body - The response body as text; it need not be JSON.
 * @returns The provider's explanation, trimmed and length-limited, or none.
 */
export const jsonRpcErrorMessage = (body: string): Option.Option<string> =>
	decodeJson(body).pipe(
		Option.flatMap(decodeMcpEnvelope),
		Option.flatMap((envelope) => Option.fromNullishOr(envelope.error)),
		Option.flatMap((error) => rpcErrorMessage(error.message)),
	);
