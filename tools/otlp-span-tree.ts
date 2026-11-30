/**
 * Decodes OTLP/JSON trace exports and renders them as indented span trees.
 *
 * Shared by the local collector (`otlp-collector.ts`) and the in-process trace runner
 * (`trace-tool-call.ts`), so both print the same view of what the tools did.
 */
import { Option, Schema } from "effect";

const OtlpAnyValue = Schema.Struct({
	stringValue: Schema.optionalKey(Schema.String),
	boolValue: Schema.optionalKey(Schema.Boolean),
	intValue: Schema.optionalKey(Schema.Union([Schema.String, Schema.Number])),
	doubleValue: Schema.optionalKey(Schema.Number),
	arrayValue: Schema.optionalKey(Schema.Unknown),
	kvlistValue: Schema.optionalKey(Schema.Unknown),
});

const OtlpKeyValue = Schema.Struct({ key: Schema.String, value: OtlpAnyValue });

const OtlpSpan = Schema.Struct({
	traceId: Schema.String,
	spanId: Schema.String,
	parentSpanId: Schema.OptionFromOptionalNullOr(Schema.String),
	name: Schema.String,
	startTimeUnixNano: Schema.String,
	endTimeUnixNano: Schema.String,
	attributes: Schema.Array(OtlpKeyValue),
	events: Schema.Array(Schema.Struct({ name: Schema.String, attributes: Schema.Array(OtlpKeyValue) })),
	status: Schema.Struct({
		code: Schema.Number,
		message: Schema.OptionFromOptionalKey(Schema.String),
	}),
});

const OtlpTraceExport = Schema.Struct({
	resourceSpans: Schema.Array(
		Schema.Struct({ scopeSpans: Schema.Array(Schema.Struct({ spans: Schema.Array(OtlpSpan) })) }),
	),
});

const decodeOtlpTraceExport = Schema.decodeUnknownOption(OtlpTraceExport);

/** OTLP status code that marks a span as failed. */
const OTLP_STATUS_ERROR = 2;

/** One finished span, reduced to what the tree view prints. */
export interface RecordedSpan {
	/** Trace the span belongs to, as 32 hex characters. */
	readonly traceId: string;
	/** Span identifier, as 16 hex characters. */
	readonly spanId: string;
	/** Parent span in the same trace; none for a root span. */
	readonly parentSpanId: Option.Option<string>;
	/** Span name, such as `PublicWebClient.get` or `GET`. */
	readonly name: string;
	/** Start time in nanoseconds since the Unix epoch. */
	readonly startNanos: bigint;
	/** End time in nanoseconds since the Unix epoch. */
	readonly endNanos: bigint;
	/** Span attributes with primitive values rendered as text. */
	readonly attributes: ReadonlyMap<string, string>;
	/** Failure message when the span ended with an error; none otherwise. */
	readonly error: Option.Option<string>;
	/** Whether the span's fiber was interrupted, as on cancellation or timeout. */
	readonly interrupted: boolean;
}

const attributeText = (value: typeof OtlpAnyValue.Type): string => {
	if (value.stringValue !== undefined) return value.stringValue;
	if (value.boolValue !== undefined) return String(value.boolValue);
	if (value.intValue !== undefined) return String(value.intValue);
	if (value.doubleValue !== undefined) return String(value.doubleValue);
	return JSON.stringify(value.arrayValue ?? value.kvlistValue ?? null);
};

/**
 * Reads the spans out of one OTLP/JSON trace export body.
 *
 * @param body - Parsed JSON of a `POST /v1/traces` request.
 * @returns The spans in export order, or none when the body is not an OTLP trace export.
 */
export const recordedSpansFromOtlpExport = (body: unknown): Option.Option<ReadonlyArray<RecordedSpan>> =>
	Option.map(decodeOtlpTraceExport(body), (exported) =>
		exported.resourceSpans.flatMap((resource) =>
			resource.scopeSpans.flatMap((scope) =>
				scope.spans.map((span): RecordedSpan => {
					const attributes = new Map(span.attributes.map(({ key, value }) => [key, attributeText(value)]));
					const exceptionMessage = span.events
						.filter((event) => event.name === "exception")
						.flatMap((event) => event.attributes)
						.find((attribute) => attribute.key === "exception.message");
					return {
						traceId: span.traceId,
						spanId: span.spanId,
						parentSpanId: Option.filter(span.parentSpanId, (parent) => parent !== ""),
						name: span.name,
						startNanos: BigInt(span.startTimeUnixNano),
						endNanos: BigInt(span.endTimeUnixNano),
						attributes,
						error:
							span.status.code === OTLP_STATUS_ERROR
								? Option.orElse(span.status.message, () =>
										Option.map(Option.fromNullishOr(exceptionMessage), ({ value }) => attributeText(value)),
									)
								: Option.none(),
						interrupted: attributes.get("effect.fiber.interrupted") === "true",
					};
				}),
			),
		),
	);

const formatDuration = (nanos: bigint): string => {
	const millis = Number(nanos) / 1_000_000;
	if (millis >= 1_000) return `${(millis / 1_000).toFixed(2)}s`;
	if (millis >= 10) return `${millis.toFixed(0)}ms`;
	return `${millis.toFixed(2)}ms`;
};

/** Attributes left out of the tree because they repeat the span name or carry stack traces. */
const HIDDEN_ATTRIBUTES = new Set(["code.stacktrace", "effect.fiber.interrupted"]);

const MAX_ATTRIBUTE_CHARS = 120;

const formatAttributes = (span: RecordedSpan): string =>
	[...span.attributes]
		.filter(([key]) => !HIDDEN_ATTRIBUTES.has(key))
		.map(([key, value]) => {
			const oneLine = value.replace(/\s+/g, " ");
			return `${key}=${oneLine.length > MAX_ATTRIBUTE_CHARS ? `${oneLine.slice(0, MAX_ATTRIBUTE_CHARS)}…` : oneLine}`;
		})
		.join(" ");

const formatSpanLine = (span: RecordedSpan): string => {
	const outcome = Option.match(span.error, {
		onNone: () => (span.interrupted ? " ⊘ interrupted" : ""),
		onSome: (message) => ` ✗ ${message.replace(/\s+/g, " ")}`,
	});
	const attributes = formatAttributes(span);
	return `${span.name} ${formatDuration(span.endNanos - span.startNanos)}${outcome}${attributes ? `  ${attributes}` : ""}`;
};

/**
 * Renders spans as one indented tree per trace, children ordered by start time.
 *
 * **Details**
 *
 * A span whose parent is not among `spans` is printed as a root, so a partial export still
 * renders. Each line shows the span name, its duration, a failure or interruption marker, and
 * its attributes.
 *
 * @param spans - Finished spans from any number of traces, in any order.
 * @returns The tree as text, one span per line; empty when there are no spans.
 */
export const renderSpanTrees = (spans: ReadonlyArray<RecordedSpan>): string => {
	const known = new Set(spans.map((span) => span.spanId));
	const childrenByParent = new Map<string, Array<RecordedSpan>>();
	const roots: Array<RecordedSpan> = [];
	for (const span of spans) {
		const parent = Option.filter(span.parentSpanId, (id) => known.has(id));
		if (Option.isNone(parent)) {
			roots.push(span);
			continue;
		}
		const siblings = childrenByParent.get(parent.value) ?? [];
		siblings.push(span);
		childrenByParent.set(parent.value, siblings);
	}
	const byStart = (left: RecordedSpan, right: RecordedSpan): number =>
		left.startNanos < right.startNanos ? -1 : left.startNanos > right.startNanos ? 1 : 0;

	const lines: Array<string> = [];
	const visit = (span: RecordedSpan, prefix: string, isLast: boolean, isRoot: boolean): void => {
		lines.push(`${isRoot ? "" : `${prefix}${isLast ? "└─ " : "├─ "}`}${formatSpanLine(span)}`);
		const children = (childrenByParent.get(span.spanId) ?? []).sort(byStart);
		const childPrefix = isRoot ? "" : `${prefix}${isLast ? "   " : "│  "}`;
		children.forEach((child, index) => visit(child, childPrefix, index === children.length - 1, false));
	};
	for (const root of roots.sort(byStart)) visit(root, "", true, true);
	return lines.join("\n");
};
