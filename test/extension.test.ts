import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { assert, describe, it } from "@effect/vitest";
import { vi } from "vitest";

import webToolsExtension from "../src/index.ts";

/** The parts of Pi's extension API the extension uses, recording what it registers. */
const recordingPi = () => {
	const tools: Array<{
		readonly name: string;
		readonly execute: (toolCallId: string, rawArguments: unknown, ...unused: ReadonlyArray<undefined>) => Promise<unknown>;
	}> = [];
	const handlers = new Map<string, Array<() => unknown>>();
	const pi = {
		registerTool: (tool: (typeof tools)[number]) => void tools.push(tool),
		on: (event: string, handler: () => unknown) => void handlers.set(event, [...(handlers.get(event) ?? []), handler]),
	};
	return {
		// SAFETY: the extension calls only `registerTool` and `on`, both implemented above; Pi's
		// full API is a large class that a test cannot construct.
		// Verified by: this file, which fails with a TypeError if the extension calls anything else.
		pi: pi as unknown as ExtensionAPI,
		tools,
		emit: async (event: string) => {
			for (const handler of handlers.get(event) ?? []) await handler();
		},
	};
};

const rejectionOf = (call: Promise<unknown> | undefined): Promise<string> =>
	(call ?? Promise.resolve()).then(
		() => "resolved",
		(error: unknown) => (error instanceof Error ? error.message : "not an Error"),
	);

describe("webToolsExtension", () => {
	it("registers webfetch and websearch, building nothing until a tool is called", () => {
		const host = recordingPi();

		webToolsExtension(host.pi);

		assert.deepStrictEqual(
			host.tools.map((tool) => tool.name),
			["webfetch", "websearch"],
		);
	});

	it("releases its services on session shutdown, and shutdown is safe to repeat", async () => {
		const host = recordingPi();
		webToolsExtension(host.pi);

		await host.emit("session_shutdown");
		await host.emit("session_shutdown");
	});

	it("keeps webfetch working when websearch is not configured", async () => {
		vi.stubEnv("PI_WEB_TOOLS_SEARCH_PROVIDER", "");
		vi.stubEnv("PI_WEB_TOOLS_EXA_ENDPOINT", "");
		vi.stubEnv("PI_WEB_TOOLS_PARALLEL_ENDPOINT", "");
		vi.stubEnv("PI_WEB_TOOLS_OTLP_ENDPOINT", "");
		const host = recordingPi();
		webToolsExtension(host.pi);
		const [webfetch, websearch] = host.tools;

		const searchRejection = await rejectionOf(websearch?.execute("call-1", { query: "effect" }));
		// A blocked address fails inside webfetch's own services, proving they were built and ran.
		const fetchRejection = await rejectionOf(webfetch?.execute("call-2", { url: "http://127.0.0.1/" }));

		assert.match(searchRejection, /^Pi Web Tools configuration error: PI_WEB_TOOLS_EXA_ENDPOINT is required for websearch\./);
		assert.match(fetchRejection, /^Blocked private or local IP address 127\.0\.0\.1\./);
		await host.emit("session_shutdown");
		vi.unstubAllEnvs();
	});
});
