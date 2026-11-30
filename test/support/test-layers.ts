/** Service layers for tests: production services over the fake web and a fixed DNS table. */
import { Layer } from "effect";

import { pageFetcherLayerWithoutDependencies } from "../../src/fetch/page-fetcher.ts";
import { pdfTextExtractorLayer } from "../../src/fetch/pdf-text-extractor.ts";
import { publicWebAddressGuardLayerWithoutDependencies } from "../../src/fetch/public-web-address-guard.ts";
import { publicWebClientLayerWithoutDependencies } from "../../src/fetch/public-web-client.ts";
import { searchBackendsLayerWithoutDependencies } from "../../src/search/search-backends.ts";
import { searchProviderCooldownsLayer } from "../../src/search/search-provider-cooldowns.ts";
import { searchProviderMcpClientLayerWithoutDependencies } from "../../src/search/search-provider-mcp-client.ts";
import { webSearchSettingsLayer } from "../../src/search/web-search-settings.ts";
import { webSearcherLayerWithoutDependencies } from "../../src/search/web-searcher.ts";
import { environmentLayer } from "./environment.ts";
import { inMemoryToolOutputStoreLayer } from "./in-memory-tool-output-store.ts";
import { PROVIDER_ENDPOINTS } from "./search-fixtures.ts";
import { type FakeWebResponder, fakeWebLayer, PUBLIC_TEST_ADDRESS, staticDnsLayer } from "./fake-web.ts";

/** Host names the fake web treats as public sites unless a test overrides the table. */
export const DEFAULT_TEST_HOSTS: Readonly<Record<string, ReadonlyArray<string>>> = {
	"example.com": [PUBLIC_TEST_ADDRESS],
	"www.example.com": [PUBLIC_TEST_ADDRESS],
	"cdn.example.com": [PUBLIC_TEST_ADDRESS],
	"internal.example.com": ["10.0.0.5"],
};

/**
 * Layer that provides the production `PublicWebClient` and address guard over the fake web.
 *
 * @param respond - Answers each request the client sends.
 * @param hosts - DNS table; defaults to {@link DEFAULT_TEST_HOSTS}.
 */
export const publicWebClientTestLayer = (
	respond: FakeWebResponder,
	hosts: Readonly<Record<string, ReadonlyArray<string>>> = DEFAULT_TEST_HOSTS,
) =>
	publicWebClientLayerWithoutDependencies.pipe(
		Layer.provideMerge(publicWebAddressGuardLayerWithoutDependencies),
		Layer.provideMerge(Layer.merge(fakeWebLayer(respond), staticDnsLayer(hosts))),
	);

/**
 * Layer that provides the production `PageFetcher`, with the real PDF extractor, over the fake web.
 *
 * @param respond - Answers each request the fetcher sends.
 */
export const pageFetcherTestLayer = (
	respond: FakeWebResponder,
	hosts: Readonly<Record<string, ReadonlyArray<string>>> = DEFAULT_TEST_HOSTS,
) =>
	pageFetcherLayerWithoutDependencies.pipe(
		Layer.provideMerge(Layer.merge(publicWebClientTestLayer(respond, hosts), pdfTextExtractorLayer)),
	);

/**
 * Layer that provides the production `SearchProviderMcpClient` over the fake web.
 *
 * @param respond - Answers each request the client sends to a provider.
 */
export const searchProviderMcpClientTestLayer = (respond: FakeWebResponder) =>
	searchProviderMcpClientLayerWithoutDependencies.pipe(Layer.provideMerge(fakeWebLayer(respond)));

/**
 * Layer that provides everything `webfetch` requires: the production fetch services over the
 * fake web, and an in-memory output store.
 *
 * @param respond - Answers each request the tool sends.
 */
export const webFetchToolTestLayer = (
	respond: FakeWebResponder,
	hosts: Readonly<Record<string, ReadonlyArray<string>>> = DEFAULT_TEST_HOSTS,
) => Layer.merge(pageFetcherTestLayer(respond, hosts), inMemoryToolOutputStoreLayer);

/** Environment that configures Exa as primary and Parallel as fallback, both on the fake web. */
export const BOTH_PROVIDERS_ENVIRONMENT: Readonly<Record<string, string>> = {
	PI_WEB_TOOLS_EXA_ENDPOINT: PROVIDER_ENDPOINTS.exa,
	PI_WEB_TOOLS_PARALLEL_ENDPOINT: PROVIDER_ENDPOINTS.parallel,
};

/**
 * Layer that provides everything `websearch` requires: the production search services,
 * configured from `variables`, calling providers on the fake web, with an in-memory output store.
 *
 * @param respond - Answers each request sent to a provider endpoint.
 * @param variables - Environment the settings are read from; defaults to both providers.
 */
export const webSearchToolTestLayer = (
	respond: FakeWebResponder,
	variables: Readonly<Record<string, string>> = BOTH_PROVIDERS_ENVIRONMENT,
) =>
	webSearcherLayerWithoutDependencies.pipe(
		Layer.provideMerge(searchBackendsLayerWithoutDependencies),
		Layer.provideMerge(
			Layer.mergeAll(
				webSearchSettingsLayer.pipe(Layer.provide(environmentLayer(variables))),
				searchProviderMcpClientTestLayer(respond),
				searchProviderCooldownsLayer,
				inMemoryToolOutputStoreLayer,
			),
		),
	);
