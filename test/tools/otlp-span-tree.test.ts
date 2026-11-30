import { assert, describe, it } from "@effect/vitest";
import { Option } from "effect";

import { recordedSpansFromOtlpExport, renderSpanTrees } from "../../tools/otlp-span-tree.ts";

const span = (fields: {
	readonly name: string;
	readonly spanId: string;
	readonly parentSpanId?: string;
	readonly startMillis: number;
	readonly endMillis: number;
	readonly attributes?: Record<string, string | number | boolean>;
	readonly error?: string;
	readonly traceId?: string;
}) => ({
	traceId: fields.traceId ?? "0af7651916cd43dd8448eb211c80319c",
	spanId: fields.spanId,
	parentSpanId: fields.parentSpanId,
	name: fields.name,
	kind: 1,
	startTimeUnixNano: String(BigInt(fields.startMillis) * 1_000_000n),
	endTimeUnixNano: String(BigInt(fields.endMillis) * 1_000_000n),
	attributes: Object.entries(fields.attributes ?? {}).map(([key, value]) => ({
		key,
		value: typeof value === "string" ? { stringValue: value } : typeof value === "number" ? { intValue: value } : { boolValue: value },
	})),
	events:
		fields.error === undefined
			? []
			: [{ name: "exception", attributes: [{ key: "exception.message", value: { stringValue: fields.error } }] }],
	status: fields.error === undefined ? { code: 0 } : { code: 2, message: fields.error },
});

const exportOf = (...spans: ReadonlyArray<unknown>) => ({
	resourceSpans: [{ resource: { attributes: [] }, scopeSpans: [{ scope: { name: "effect" }, spans }] }],
});

const spansOf = (body: unknown) => Option.getOrThrow(recordedSpansFromOtlpExport(body));

describe("recordedSpansFromOtlpExport", () => {
	it("reads names, timing, parents, attributes, and failures", () => {
		const [root, child] = spansOf(
			exportOf(
				span({ name: "root", spanId: "aaaa", startMillis: 0, endMillis: 20 }),
				span({
					name: "child",
					spanId: "bbbb",
					parentSpanId: "aaaa",
					startMillis: 5,
					endMillis: 15,
					attributes: { "http.response.status_code": 404, ok: false, host: "example.com" },
					error: "Request failed",
				}),
			),
		);

		assert.deepStrictEqual(root?.parentSpanId, Option.none());
		assert.deepStrictEqual(root?.error, Option.none());
		assert.deepStrictEqual(child?.parentSpanId, Option.some("aaaa"));
		assert.deepStrictEqual(child?.error, Option.some("Request failed"));
		assert.strictEqual(child?.endNanos === undefined ? undefined : child.endNanos - child.startNanos, 10_000_000n);
		assert.deepStrictEqual(
			[...(child?.attributes ?? [])],
			[
				["http.response.status_code", "404"],
				["ok", "false"],
				["host", "example.com"],
			],
		);
	});

	it("marks spans whose fiber was interrupted", () => {
		const [interrupted] = spansOf(
			exportOf(span({ name: "slow", spanId: "aaaa", startMillis: 0, endMillis: 1, attributes: { "effect.fiber.interrupted": true } })),
		);

		assert.isTrue(interrupted?.interrupted);
	});

	it("rejects bodies that are not OTLP trace exports", () => {
		assert.deepStrictEqual(recordedSpansFromOtlpExport({ resourceLogs: [] }), Option.none());
		assert.deepStrictEqual(recordedSpansFromOtlpExport("text"), Option.none());
	});
});

describe("renderSpanTrees", () => {
	it("draws children under their parents in start order, with durations, outcomes, and attributes", () => {
		const tree = renderSpanTrees(
			spansOf(
				exportOf(
					// Exported child-first, as spans end; the tree is ordered by start time.
					span({ name: "second", spanId: "cccc", parentSpanId: "aaaa", startMillis: 12, endMillis: 1_512, error: "boom\nstack line" }),
					span({ name: "grandchild", spanId: "dddd", parentSpanId: "bbbb", startMillis: 2, endMillis: 3 }),
					span({ name: "first", spanId: "bbbb", parentSpanId: "aaaa", startMillis: 1, endMillis: 11, attributes: { n: 1 } }),
					span({
						name: "cancelled",
						spanId: "eeee",
						parentSpanId: "aaaa",
						startMillis: 1_513,
						endMillis: 1_514,
						attributes: { "effect.fiber.interrupted": true },
					}),
					span({ name: "root", spanId: "aaaa", startMillis: 0, endMillis: 1_600 }),
				),
			),
		);

		assert.strictEqual(
			tree,
			[
				"root 1.60s",
				"├─ first 10ms  n=1",
				"│  └─ grandchild 1.00ms",
				"├─ second 1.50s ✗ boom stack line",
				"└─ cancelled 1.00ms ⊘ interrupted",
			].join("\n"),
		);
	});

	it("draws a span whose parent was not exported as a root, so partial traces still render", () => {
		const tree = renderSpanTrees(
			spansOf(exportOf(span({ name: "orphan", spanId: "bbbb", parentSpanId: "missing", startMillis: 0, endMillis: 2 }))),
		);

		assert.strictEqual(tree, "orphan 2.00ms");
	});

	it("draws nothing for no spans", () => {
		assert.strictEqual(renderSpanTrees([]), "");
	});
});
