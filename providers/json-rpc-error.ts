import { Redacted, type Redacted as RedactedValue } from "../redacted.ts";

const MAX_PROVIDER_ERROR_MESSAGE_CHARS = 600;

/**
 * Extract a JSON-RPC `error.message` from an untrusted provider response body, if present.
 * Providers use this to explain failures (e.g. rate limits and how to lift them).
 */
export function extractJsonRpcErrorMessage(body: string): string | undefined {
	let envelope: unknown;
	try {
		envelope = JSON.parse(body);
	} catch {
		return undefined;
	}
	if (!isRecord(envelope) || !isRecord(envelope["error"])) return undefined;
	const message = envelope["error"]["message"];
	if (typeof message !== "string" || !message.trim()) return undefined;
	return message.trim().slice(0, MAX_PROVIDER_ERROR_MESSAGE_CHARS);
}

/** Build the bearer authorization header for an optional provider API key. */
export function bearerAuthorizationHeader(apiKey: RedactedValue<string> | undefined): Record<string, string> {
	return apiKey ? { authorization: `Bearer ${Redacted.value(apiKey)}` } : {};
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}
