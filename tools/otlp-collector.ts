/**
 * Local OTLP/HTTP collector for debugging pi-web-tools inside a real Pi session.
 *
 * Run `npm run trace:collect`, then start Pi with `PI_WEB_TOOLS_OTLP_ENDPOINT` set to the URL
 * this prints. Each finished trace is printed as a span tree, and every export is appended as
 * JSON lines under `.traces/` for later inspection with `jq`.
 *
 * Deliberately plain Node with no dependency on the code under test, so a bug in the tools or
 * their runtime cannot hide its own trace.
 */
import { appendFileSync, mkdirSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { Option } from "effect";

import { type RecordedSpan, recordedSpansFromOtlpExport, renderSpanTrees } from "./otlp-span-tree.ts";

const { values: options } = parseArgs({
	options: {
		port: { type: "string", default: "4318" },
		dir: { type: "string", default: ".traces" },
	},
});

const port = Number.parseInt(options.port, 10);
const directory = options.dir;
mkdirSync(directory, { recursive: true });

/** Largest export body accepted, so a runaway client cannot exhaust the collector's memory. */
const MAX_EXPORT_BYTES = 32 * 1024 * 1024;

const pendingByTrace = new Map<string, Array<RecordedSpan>>();

const printTrace = (traceId: string): void => {
	const spans = pendingByTrace.get(traceId);
	if (spans === undefined) return;
	pendingByTrace.delete(traceId);
	console.log(`\n── trace ${traceId} (${spans.length} spans) ──`);
	console.log(renderSpanTrees(spans));
};

const acceptTraces = (body: unknown): void => {
	const spans = recordedSpansFromOtlpExport(body);
	if (Option.isNone(spans)) {
		console.error("Ignored a /v1/traces export that is not OTLP/JSON trace data.");
		return;
	}
	const finishedTraces = new Set<string>();
	for (const span of spans.value) {
		const pending = pendingByTrace.get(span.traceId) ?? [];
		pending.push(span);
		pendingByTrace.set(span.traceId, pending);
		// A root span ends after all of its children, so its arrival completes the trace.
		if (Option.isNone(span.parentSpanId)) finishedTraces.add(span.traceId);
	}
	for (const traceId of finishedTraces) printTrace(traceId);
};

const server = createServer((request, response) => {
	const chunks: Array<Buffer> = [];
	let bytes = 0;
	request.on("data", (chunk: Buffer) => {
		bytes += chunk.byteLength;
		if (bytes > MAX_EXPORT_BYTES) {
			response.writeHead(413).end();
			request.destroy();
			return;
		}
		chunks.push(chunk);
	});
	request.on("end", () => {
		const signal = /^\/v1\/(traces|logs|metrics)$/.exec(request.url ?? "")?.[1];
		if (request.method !== "POST" || signal === undefined) {
			response.writeHead(404).end();
			return;
		}
		const text = Buffer.concat(chunks).toString("utf8");
		let body: unknown;
		try {
			body = JSON.parse(text);
		} catch {
			response.writeHead(400).end();
			return;
		}
		appendFileSync(join(directory, `${signal}.jsonl`), `${JSON.stringify(body)}\n`);
		if (signal === "traces") acceptTraces(body);
		response.writeHead(200, { "content-type": "application/json" }).end("{}");
	});
});

server.listen(port, "127.0.0.1", () => {
	console.log(`OTLP collector listening. Start Pi with:\n`);
	console.log(`  PI_WEB_TOOLS_OTLP_ENDPOINT=http://127.0.0.1:${port} pi -e .\n`);
	console.log(`Raw exports are appended to ${directory}/{traces,logs}.jsonl. Press Ctrl+C to stop.`);
});

process.on("SIGINT", () => {
	// Traces whose root span never arrived (a still-running or crashed call) are printed as they are.
	for (const traceId of [...pendingByTrace.keys()]) printTrace(traceId);
	server.close();
	process.exit(0);
});
