import test from "node:test";
import assert from "node:assert/strict";
import { err, ok, type Result } from "../result.ts";
import { SearchWeb } from "../search-web.ts";
import { createWebSearchTool } from "../websearch.ts";
import { parsePublicHttpUrl } from "../types.ts";
import type { WebToolsSettings } from "../types.ts";
import type { ToolOutputStore, ToolOutputStoreError } from "../tool-output.ts";
import type { SearchProvider, SearchProviderError, SearchProviderRequest, SearchProviderSuccess } from "../providers/types.ts";

const endpoint = parsePublicHttpUrl("https://example.test/mcp");
assert.equal(endpoint._tag, "ok");

const settings: WebToolsSettings = {
	fetch: {
		defaultFormat: "markdown",
		timeoutSeconds: 30,
		maxResponseBytes: 5 * 1024 * 1024,
		blockPrivateHosts: true,
		maxRedirects: 5,
		fallbackUserAgent: "opencode",
	},
	search: {
		enabled: true,
		providers: [{ name: "exa", endpoint: endpoint.value }],
		timeoutSeconds: 25,
		defaultMaxResults: 8,
		defaultDepth: "auto",
	},
};

class FakeProvider implements SearchProvider {
	constructor(private readonly response: Result<SearchProviderSuccess, SearchProviderError>) {}

	async search(
		_input: SearchProviderRequest,
		_options?: { readonly signal?: AbortSignal },
	): Promise<Result<SearchProviderSuccess, SearchProviderError>> {
		return this.response;
	}
}

class UnusedOutputStore implements ToolOutputStore {
	async writeTextFile(
		_prefix: string,
		_fileName: string,
		_content: string,
	): Promise<Result<string, ToolOutputStoreError>> {
		return ok("/tmp/unused.txt");
	}
}

test("websearch execute throws safe message for provider protocol failures", async () => {
	const searchWeb = new SearchWeb({
		settings: settings.search,
		provider: new FakeProvider(
			err({
				_tag: "SearchProviderProtocolInvalid",
				provider: "exa",
				reason: "missing result content raw details",
			}),
		),
	});
	const tool = createWebSearchTool({ settings: settings.search, searchWeb, outputStore: new UnusedOutputStore() });

	await assert.rejects(
		tool.execute("id", { query: "example" }),
		/Search provider returned an invalid response/,
	);
});

test("websearch execute names every provider and tells the model not to retry when all are rate limited", async () => {
	const searchWeb = new SearchWeb({
		settings: settings.search,
		provider: new FakeProvider(err({ _tag: "SearchProvidersRateLimited", providers: ["exa", "parallel"], retryAfterMs: 42_500 })),
	});
	const tool = createWebSearchTool({ settings: settings.search, searchWeb, outputStore: new UnusedOutputStore() });

	await assert.rejects(
		tool.execute("id", { query: "example" }),
		/All configured search providers \(exa, parallel\) are rate limited\. Do not retry websearch for ~43s/,
	);
});

test("websearch execute surfaces the provider's rate-limit explanation", async () => {
	const searchWeb = new SearchWeb({
		settings: settings.search,
		provider: new FakeProvider(err({ _tag: "SearchProviderRateLimited", provider: "exa", safeMessage: "Exa (429): create an API key" })),
	});
	const tool = createWebSearchTool({ settings: settings.search, searchWeb, outputStore: new UnusedOutputStore() });

	await assert.rejects(
		tool.execute("id", { query: "example" }),
		/Exa \(429\): create an API key\. Do not retry websearch for a minute/,
	);
});

test("websearch execute saves the raw response behind unrecognized-format errors", async () => {
	const writes: Array<{ fileName: string; content: string }> = [];
	const outputStore: ToolOutputStore = {
		async writeTextFile(_prefix, fileName, content) {
			writes.push({ fileName, content });
			return ok("/tmp/pi-websearch-x/unrecognized-exa-response.txt");
		},
	};
	const searchWeb = new SearchWeb({
		settings: settings.search,
		provider: new FakeProvider(err({ _tag: "SearchProviderNoRecognizedResults", provider: "exa", responseText: "weird body" })),
	});
	const tool = createWebSearchTool({ settings: settings.search, searchWeb, outputStore });

	await assert.rejects(
		tool.execute("id", { query: "example" }),
		/unrecognized response format\. Raw provider response saved to \/tmp\/pi-websearch-x\/unrecognized-exa-response\.txt/,
	);
	assert.deepEqual(writes, [{ fileName: "unrecognized-exa-response.txt", content: "weird body" }]);
});
