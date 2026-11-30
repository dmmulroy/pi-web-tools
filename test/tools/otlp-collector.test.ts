import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import { Effect } from "effect";

/** Asks the operating system for a port nothing is listening on. */
const freePort = Effect.callback<number>((resume) => {
	const probe = createServer();
	probe.listen(0, "127.0.0.1", () => {
		const address = probe.address();
		const port = typeof address === "object" && address !== null ? address.port : 0;
		probe.close(() => resume(Effect.succeed(port)));
	});
});

/** Starts the collector script and resolves once it reports that it is listening. */
const runningCollector = (port: number, directory: string) =>
	Effect.acquireRelease(
		Effect.callback<{ readonly output: () => string; readonly stop: () => void }>((resume) => {
			const child = spawn(process.execPath, ["tools/otlp-collector.ts", "--port", String(port), "--dir", directory], {
				stdio: ["ignore", "pipe", "inherit"],
			});
			let output = "";
			child.stdout.on("data", (chunk: Buffer) => {
				const wasListening = output.includes("OTLP collector listening");
				output += chunk.toString("utf8");
				if (!wasListening && output.includes("OTLP collector listening")) {
					resume(Effect.succeed({ output: () => output, stop: () => void child.kill("SIGKILL") }));
				}
			});
		}),
		(collector) => Effect.sync(collector.stop),
	);

const tracesExport = {
	resourceSpans: [
		{
			resource: { attributes: [] },
			scopeSpans: [
				{
					scope: { name: "effect" },
					spans: [
						{
							traceId: "0af7651916cd43dd8448eb211c80319c",
							spanId: "b7ad6b7169203331",
							parentSpanId: "00f067aa0ba902b7",
							name: "PublicWebClient.get",
							kind: 1,
							startTimeUnixNano: "1000000",
							endTimeUnixNano: "5000000",
							attributes: [{ key: "http.response.status_code", value: { intValue: 200 } }],
							events: [],
							status: { code: 0 },
						},
						{
							traceId: "0af7651916cd43dd8448eb211c80319c",
							spanId: "00f067aa0ba902b7",
							name: "WebFetchTool.execute",
							kind: 1,
							startTimeUnixNano: "0",
							endTimeUnixNano: "9000000",
							attributes: [],
							events: [],
							status: { code: 0 },
						},
					],
				},
			],
		},
	],
};

describe("tools/otlp-collector.ts", () => {
	it.live(
		"prints each finished trace as a tree and appends the raw export to a file",
		() =>
			Effect.gen(function* () {
				const directory = mkdtempSync(join(tmpdir(), "pi-web-tools-collector-test-"));
				yield* Effect.addFinalizer(() => Effect.sync(() => rmSync(directory, { recursive: true, force: true })));
				const port = yield* freePort;
				const collector = yield* runningCollector(port, directory);

				const accepted = yield* Effect.promise(() =>
					fetch(`http://127.0.0.1:${port}/v1/traces`, { method: "POST", body: JSON.stringify(tracesExport) }),
				);
				const refused = yield* Effect.promise(() => fetch(`http://127.0.0.1:${port}/v1/other`, { method: "POST", body: "{}" }));
				const malformed = yield* Effect.promise(() => fetch(`http://127.0.0.1:${port}/v1/traces`, { method: "POST", body: "{" }));
				// The collector prints synchronously while handling the request; one turn lets the pipe drain.
				yield* Effect.sleep("100 millis");

				assert.strictEqual(accepted.status, 200);
				assert.strictEqual(refused.status, 404);
				assert.strictEqual(malformed.status, 400);
				assert.include(collector.output(), `PI_WEB_TOOLS_OTLP_ENDPOINT=http://127.0.0.1:${port}`);
				assert.include(
					collector.output(),
					"WebFetchTool.execute 9.00ms\n└─ PublicWebClient.get 4.00ms  http.response.status_code=200",
				);
				assert.deepStrictEqual(JSON.parse(readFileSync(join(directory, "traces.jsonl"), "utf8").trim()), tracesExport);
			}),
		15_000,
	);
});
