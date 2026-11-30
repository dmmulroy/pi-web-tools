import { assert, describe, it } from "@effect/vitest";
import { Arbitrary, Option, Result, Schema } from "effect";

import {
	decodeMcpToolCallResponse,
	jsonRpcErrorMessage,
	type McpToolCallOutcome,
	mcpToolCallRequest,
	sseDataPayloads,
} from "../../src/search/mcp-tool-call.ts";
import { SingleLineText } from "../support/arbitraries.ts";

const toolResult = (texts: ReadonlyArray<string>, extra: Record<string, unknown> = {}) => ({
	jsonrpc: "2.0",
	id: 1,
	result: { content: texts.map((text) => ({ type: "text", text })), ...extra },
});

const sseEvent = (message: unknown): string => `event: message\ndata: ${JSON.stringify(message)}\n\n`;

const decoded = (body: string, contentType: string): McpToolCallOutcome | string =>
	Result.match(decodeMcpToolCallResponse(body, contentType), {
		onFailure: (reason) => `invalid: ${reason}`,
		onSuccess: (outcome) => outcome,
	});

const toolResultOf = (
	texts: ReadonlyArray<string>,
	structuredContent: Option.Option<unknown> = Option.none(),
): McpToolCallOutcome => ({
	_tag: "ToolResult",
	texts,
	structuredContent,
});

describe("mcpToolCallRequest", () => {
	it("builds a JSON-RPC tools/call request", () => {
		assert.deepStrictEqual(mcpToolCallRequest("web_search", { objective: "effect", search_queries: ["effect"] }), {
			jsonrpc: "2.0",
			id: 1,
			method: "tools/call",
			params: { name: "web_search", arguments: { objective: "effect", search_queries: ["effect"] } },
		});
	});
});

describe("sseDataPayloads", () => {
	it("joins multi-line data, ignores other fields, and accepts CRLF and a missing final blank line", () => {
		assert.deepStrictEqual(sseDataPayloads("event: message\r\nid: 7\r\ndata: one\r\ndata: two\r\n\r\n: comment\ndata: three"), [
			"one\ntwo",
			"three",
		]);
		assert.deepStrictEqual(sseDataPayloads("event: ping\n\n"), []);
	});

	it.prop(
		"recovers every event's data, in order, from a well-formed stream",
		[Arbitrary.array(Arbitrary.schema(SingleLineText), { maxLength: 6 })],
		([payloads]) => {
			const stream = payloads.map((payload) => `event: message\ndata: ${payload}\n\n`).join("");
			assert.deepStrictEqual(sseDataPayloads(stream), payloads);
		},
	);
});

describe("decodeMcpToolCallResponse", () => {
	it("reads the text blocks of a JSON response, trimmed, skipping blank and non-text blocks", () => {
		const body = JSON.stringify({
			result: {
				content: [{ type: "text", text: "  first  " }, { type: "image", data: "…" }, { type: "text", text: "   " }, "junk", { type: "text", text: "second" }],
			},
		});
		assert.deepStrictEqual(decoded(body, "application/json"), toolResultOf(["first", "second"]));
	});

	it("reads an event-stream response, even when the Content-Type does not say so", () => {
		assert.deepStrictEqual(decoded(sseEvent(toolResult(["found"])), "text/event-stream"), toolResultOf(["found"]));
		assert.deepStrictEqual(decoded(sseEvent(toolResult(["found"])), "application/json"), toolResultOf(["found"]));
	});

	it("keeps structured content beside the text", () => {
		const body = JSON.stringify(toolResult(["{}"], { structuredContent: { results: [] } }));
		assert.deepStrictEqual(decoded(body, "application/json"), toolResultOf(["{}"], Option.some({ results: [] })));
	});

	it("reports a tool that ran and failed", () => {
		const body = sseEvent(toolResult(["MCP error -32602: Invalid enum value"], { isError: true }));
		assert.deepStrictEqual(decoded(body, "text/event-stream"), { _tag: "ToolError" });
	});

	it("reports a JSON-RPC error with the server's message, trimmed and length-limited", () => {
		assert.deepStrictEqual(decoded(JSON.stringify({ error: { code: -32000, message: "  quota exceeded  " } }), ""), {
			_tag: "RpcError",
			message: Option.some("quota exceeded"),
		});
		assert.deepStrictEqual(decoded(JSON.stringify({ error: { code: -32000 } }), ""), {
			_tag: "RpcError",
			message: Option.none(),
		});
		const long = decoded(JSON.stringify({ error: { message: "x".repeat(5_000) } }), "");
		assert.strictEqual(typeof long !== "string" && long._tag === "RpcError" && Option.getOrThrow(long.message).length, 600);
	});

	it("accepts a null error beside a result", () => {
		const body = JSON.stringify({ error: null, result: { content: [{ type: "text", text: "ok" }] } });
		assert.deepStrictEqual(decoded(body, "application/json"), toolResultOf(["ok"]));
	});

	it("skips progress notifications and malformed events when a response is present", () => {
		const stream =
			sseEvent({ jsonrpc: "2.0", method: "notifications/progress", params: { progress: 1 } }) +
			"data: {not json\n\n" +
			sseEvent(toolResult(["found"]));
		assert.deepStrictEqual(decoded(stream, "text/event-stream"), toolResultOf(["found"]));
	});

	it("joins the results of several events and lets an error win", () => {
		const twoResults = sseEvent(toolResult(["one"])) + sseEvent(toolResult(["two"]));
		assert.deepStrictEqual(decoded(twoResults, "text/event-stream"), toolResultOf(["one", "two"]));
		const resultThenError = sseEvent(toolResult(["one"])) + sseEvent({ error: { message: "late failure" } });
		assert.deepStrictEqual(decoded(resultThenError, "text/event-stream"), {
			_tag: "RpcError",
			message: Option.some("late failure"),
		});
	});

	it("classifies bodies that are not usable responses", () => {
		assert.strictEqual(decoded("{", "application/json"), "invalid: InvalidJson");
		assert.strictEqual(decoded("[]", "application/json"), "invalid: InvalidEnvelope");
		assert.strictEqual(decoded(JSON.stringify({ result: "text" }), "application/json"), "invalid: InvalidEnvelope");
		assert.strictEqual(decoded(JSON.stringify({ jsonrpc: "2.0", id: 1 }), "application/json"), "invalid: MissingResult");
		assert.strictEqual(decoded("event: message\ndata: {\n\n", "text/event-stream"), "invalid: InvalidJson");
		assert.strictEqual(decoded("event: ping\n\n", "text/event-stream"), "invalid: NoMessages");
	});

	it.prop(
		"decodes the same result from the JSON and event-stream forms of a response",
		[Arbitrary.array(Arbitrary.schema(SingleLineText), { maxLength: 5 })],
		([texts]) => {
			const message = toolResult(texts);
			const fromJson = decoded(JSON.stringify(message), "application/json");
			assert.deepStrictEqual(fromJson, toolResultOf(texts));
			assert.deepStrictEqual(decoded(sseEvent(message), "text/event-stream"), fromJson);
		},
	);

	it.prop("never throws, whatever the body and content type", [Schema.String, Schema.String], ([body, contentType]) => {
		const result = decodeMcpToolCallResponse(body, contentType);
		assert.isTrue(Result.isSuccess(result) || Result.isFailure(result));
	});
});

describe("jsonRpcErrorMessage", () => {
	it("finds the provider's explanation in an error body", () => {
		const body = JSON.stringify({ jsonrpc: "2.0", error: { code: -32000, message: "Rate limit exceeded. Add an API key." } });
		assert.deepStrictEqual(jsonRpcErrorMessage(body), Option.some("Rate limit exceeded. Add an API key."));
	});

	it("finds nothing in bodies that are not JSON-RPC errors", () => {
		for (const body of ["", "<html>Too Many Requests</html>", "{}", JSON.stringify({ error: "text" }), JSON.stringify({ error: { message: "   " } }), JSON.stringify({ error: { message: 42 } })]) {
			assert.deepStrictEqual(jsonRpcErrorMessage(body), Option.none(), body);
		}
	});
});
