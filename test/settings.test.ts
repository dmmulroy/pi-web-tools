import test from "node:test";
import assert from "node:assert/strict";
import { Redacted } from "../redacted.ts";
import {
	EXA_API_KEY_ENVIRONMENT_VARIABLE,
	EXA_ENDPOINT_ENVIRONMENT_VARIABLE,
	PARALLEL_ENDPOINT_ENVIRONMENT_VARIABLE,
	SEARCH_PROVIDER_ENVIRONMENT_VARIABLE,
	getWebFetchSettings,
	getWebSearchSettings,
	parseEnumSetting,
	parseIntegerSetting,
	parseOnOff,
} from "../settings.ts";

test("parseOnOff accepts on/off and falls back safely", () => {
	assert.equal(parseOnOff("on", false), true);
	assert.equal(parseOnOff("off", true), false);
	assert.equal(parseOnOff("bogus", true), true);
	assert.equal(parseOnOff(undefined, false), false);
});

test("parseIntegerSetting validates integer ranges", () => {
	assert.equal(parseIntegerSetting("30", 10, { min: 1, max: 120 }), 30);
	assert.equal(parseIntegerSetting("0", 10, { min: 1, max: 120 }), 10);
	assert.equal(parseIntegerSetting("121", 10, { min: 1, max: 120 }), 10);
	assert.equal(parseIntegerSetting("not-a-number", 10, { min: 1, max: 120 }), 10);
});

test("parseEnumSetting validates allowed values", () => {
	assert.equal(parseEnumSetting("markdown", ["markdown", "text", "html"], "text"), "markdown");
	assert.equal(parseEnumSetting("pdf", ["markdown", "text", "html"], "text"), "text");
	assert.equal(parseEnumSetting(undefined, ["markdown", "text", "html"], "text"), "text");
});

test("web fetch settings do not require Exa configuration", () => {
	assert.equal(getWebFetchSettings().defaultFormat, "markdown");
});

test("web search settings parse the Exa endpoint environment variable", () => {
	const settings = getWebSearchSettings({
		[EXA_ENDPOINT_ENVIRONMENT_VARIABLE]: "https://example.test/mcp",
	});

	assert.deepEqual(settings.providers, [{ name: "exa", endpoint: "https://example.test/mcp" }]);
});

test("web search settings parse Parallel provider configuration", () => {
	const settings = getWebSearchSettings({
		[SEARCH_PROVIDER_ENVIRONMENT_VARIABLE]: "parallel",
		[PARALLEL_ENDPOINT_ENVIRONMENT_VARIABLE]: "https://example.test/parallel",
	});

	assert.deepEqual(settings.providers, [{ name: "parallel", endpoint: "https://example.test/parallel" }]);
});

test("web search settings append other configured providers as fallbacks after the primary", () => {
	const settings = getWebSearchSettings({
		[SEARCH_PROVIDER_ENVIRONMENT_VARIABLE]: "parallel",
		[PARALLEL_ENDPOINT_ENVIRONMENT_VARIABLE]: "https://example.test/parallel",
		[EXA_ENDPOINT_ENVIRONMENT_VARIABLE]: "https://example.test/exa",
	});

	assert.deepEqual(settings.providers.map((provider) => provider.name), ["parallel", "exa"]);
});

test("web search settings require the primary endpoint even when a fallback is configured", () => {
	assert.throws(
		() => getWebSearchSettings({
			[SEARCH_PROVIDER_ENVIRONMENT_VARIABLE]: "parallel",
			[EXA_ENDPOINT_ENVIRONMENT_VARIABLE]: "https://example.test/exa",
		}),
		new Error(
			`Pi Web Tools configuration error: ${PARALLEL_ENDPOINT_ENVIRONMENT_VARIABLE} is required for websearch`,
		),
	);
});

test("web search settings reject an invalid fallback endpoint without exposing its value", () => {
	assert.throws(
		() => getWebSearchSettings({
			[EXA_ENDPOINT_ENVIRONMENT_VARIABLE]: "https://example.test/exa",
			[PARALLEL_ENDPOINT_ENVIRONMENT_VARIABLE]: "not-a-url",
		}),
		new Error(
			`Pi Web Tools configuration error: ${PARALLEL_ENDPOINT_ENVIRONMENT_VARIABLE} must be a public HTTP or HTTPS URL`,
		),
	);
});

test("web search settings require a configured Exa endpoint", () => {
	assert.throws(
		() => getWebSearchSettings({}),
		new Error(
			`Pi Web Tools configuration error: ${EXA_ENDPOINT_ENVIRONMENT_VARIABLE} is required for websearch`,
		),
	);
});

test("web search settings reject invalid Exa endpoints without exposing their value", () => {
	assert.throws(
		() => getWebSearchSettings({ [EXA_ENDPOINT_ENVIRONMENT_VARIABLE]: "not-a-url" }),
		new Error(
			`Pi Web Tools configuration error: ${EXA_ENDPOINT_ENVIRONMENT_VARIABLE} must be a public HTTP or HTTPS URL`,
		),
	);
});

test("web search settings attach provider API keys as redacted values", () => {
	const settings = getWebSearchSettings({
		[EXA_ENDPOINT_ENVIRONMENT_VARIABLE]: "https://example.test/exa",
		[EXA_API_KEY_ENVIRONMENT_VARIABLE]: "  secret-key  ",
	});

	const [exa] = settings.providers;
	assert.ok(exa.apiKey);
	assert.equal(Redacted.value(exa.apiKey), "secret-key");
	assert.doesNotMatch(JSON.stringify(settings), /secret-key/);
});

test("web search settings ignore blank API keys", () => {
	const settings = getWebSearchSettings({
		[EXA_ENDPOINT_ENVIRONMENT_VARIABLE]: "https://example.test/exa",
		[EXA_API_KEY_ENVIRONMENT_VARIABLE]: "   ",
	});

	assert.equal(settings.providers[0].apiKey, undefined);
});
