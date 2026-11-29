import test from "node:test";
import assert from "node:assert/strict";
import { err, ok, type Result } from "../result.ts";
import { FailoverSearchProvider } from "../providers/failover.ts";
import {
	DEFAULT_SEARCH_PROVIDER_COOLDOWN_MS,
	MAX_SEARCH_PROVIDER_COOLDOWN_MS,
	SearchProviderCooldowns,
} from "../providers/search-provider-cooldowns.ts";
import { parseSearchQuery, type SearchProviderName } from "../types.ts";
import type {
	NamedSearchProvider,
	SearchProviderError,
	SearchProviderRequest,
	SearchProviderSuccess,
} from "../providers/types.ts";

const query = parseSearchQuery("example");
assert.equal(query._tag, "ok");
const request: SearchProviderRequest = { query: query.value, maxResults: 5, depth: "auto" };

class FakeClock {
	time = 0;
	readonly now = () => this.time;
}

class ScriptedProvider implements NamedSearchProvider {
	calls = 0;

	constructor(
		readonly name: SearchProviderName,
		private readonly responses: Array<Result<SearchProviderSuccess, SearchProviderError>>,
	) {}

	async search(): Promise<Result<SearchProviderSuccess, SearchProviderError>> {
		const response = this.responses[Math.min(this.calls, this.responses.length - 1)];
		this.calls += 1;
		assert.ok(response);
		return response;
	}
}

const served = (provider: SearchProviderName) => ok({ provider, results: [] });
const rateLimited = (provider: SearchProviderName, retryAfterMs?: number) =>
	err({ _tag: "SearchProviderRateLimited" as const, provider, ...(retryAfterMs === undefined ? {} : { retryAfterMs }) });

const names = (providers: readonly { readonly name: SearchProviderName }[]) => providers.map((p) => p.name);
const both = [{ name: "exa" as const }, { name: "parallel" as const }];

test("SearchProviderCooldowns keeps priority order and skips providers in cooldown until they expire", () => {
	const clock = new FakeClock();
	const cooldowns = new SearchProviderCooldowns(clock.now);

	assert.deepEqual(names(cooldowns.ready(both)), ["exa", "parallel"]);

	assert.equal(cooldowns.markRateLimited("exa", 5_000), 5_000);
	assert.deepEqual(names(cooldowns.ready(both)), ["parallel"]);
	assert.equal(cooldowns.msUntilAnyReady(both), 0);

	clock.time = 5_000;
	assert.deepEqual(names(cooldowns.ready(both)), ["exa", "parallel"]);
});

test("SearchProviderCooldowns reports time until the soonest provider recovers", () => {
	const clock = new FakeClock();
	const cooldowns = new SearchProviderCooldowns(clock.now);
	cooldowns.markRateLimited("exa", 30_000);
	cooldowns.markRateLimited("parallel", 10_000);

	assert.deepEqual(cooldowns.ready(both), []);
	assert.equal(cooldowns.msUntilAnyReady(both), 10_000);
});

test("SearchProviderCooldowns applies the default and caps excessive Retry-After values", () => {
	const clock = new FakeClock();
	const cooldowns = new SearchProviderCooldowns(clock.now);

	assert.equal(cooldowns.markRateLimited("exa"), DEFAULT_SEARCH_PROVIDER_COOLDOWN_MS);
	assert.equal(cooldowns.markRateLimited("exa", 24 * 60 * 60_000), MAX_SEARCH_PROVIDER_COOLDOWN_MS);
	clock.time = MAX_SEARCH_PROVIDER_COOLDOWN_MS;
	assert.deepEqual(names(cooldowns.ready(both)), ["exa", "parallel"]);
});

test("FailoverSearchProvider falls over on rate limit and reports the serving provider", async () => {
	const clock = new FakeClock();
	const exa = new ScriptedProvider("exa", [rateLimited("exa", 30_000)]);
	const parallel = new ScriptedProvider("parallel", [served("parallel")]);
	const failover = new FailoverSearchProvider([exa, parallel], new SearchProviderCooldowns(clock.now));

	const first = await failover.search(request);
	assert.equal(first._tag, "ok");
	assert.equal(first.value.provider, "parallel");

	// Exa is cooling down, so the next call goes straight to Parallel.
	await failover.search(request);
	assert.equal(exa.calls, 1);
	assert.equal(parallel.calls, 2);

	// After the cooldown expires, Exa is primary again.
	clock.time = 30_000;
	await failover.search(request);
	assert.equal(exa.calls, 2);
});

test("FailoverSearchProvider falls over on unrecognized responses without a cooldown", async () => {
	const exa = new ScriptedProvider("exa", [
		err({ _tag: "SearchProviderNoRecognizedResults", provider: "exa", responseText: "???" }),
		served("exa"),
	]);
	const parallel = new ScriptedProvider("parallel", [served("parallel")]);
	const failover = new FailoverSearchProvider([exa, parallel], new SearchProviderCooldowns(() => 0));

	const first = await failover.search(request);
	assert.equal(first._tag === "ok" && first.value.provider, "parallel");
	const second = await failover.search(request);
	assert.equal(second._tag === "ok" && second.value.provider, "exa");
});

test("FailoverSearchProvider does not fail over on other errors", async () => {
	const exa = new ScriptedProvider("exa", [err({ _tag: "SearchProviderStatusRejected", provider: "exa", status: 500 })]);
	const parallel = new ScriptedProvider("parallel", [served("parallel")]);
	const failover = new FailoverSearchProvider([exa, parallel], new SearchProviderCooldowns(() => 0));

	const result = await failover.search(request);

	assert.equal(result._tag, "err");
	assert.equal(result.error._tag, "SearchProviderStatusRejected");
	assert.equal(parallel.calls, 0);
});

test("FailoverSearchProvider reports when every provider is rate limited, then fails fast", async () => {
	const clock = new FakeClock();
	const exa = new ScriptedProvider("exa", [rateLimited("exa", 20_000)]);
	const parallel = new ScriptedProvider("parallel", [rateLimited("parallel", 45_000)]);
	const failover = new FailoverSearchProvider([exa, parallel], new SearchProviderCooldowns(clock.now));

	const first = await failover.search(request);
	assert.deepEqual(first, err({ _tag: "SearchProvidersRateLimited", providers: ["exa", "parallel"], retryAfterMs: 20_000 }));

	clock.time = 5_000;
	const second = await failover.search(request);
	assert.deepEqual(second, err({ _tag: "SearchProvidersRateLimited", providers: ["exa", "parallel"], retryAfterMs: 15_000 }));
	assert.equal(exa.calls + parallel.calls, 2, "no network calls while every provider is cooling down");
});

test("FailoverSearchProvider with one provider keeps the provider's own rate-limit message", async () => {
	const exa = new ScriptedProvider("exa", [
		err({ _tag: "SearchProviderRateLimited", provider: "exa", safeMessage: "Exa (429): get a key" }),
	]);
	const failover = new FailoverSearchProvider([exa], new SearchProviderCooldowns(() => 0));

	const result = await failover.search(request);

	assert.deepEqual(result, err({
		_tag: "SearchProviderRateLimited",
		provider: "exa",
		safeMessage: "Exa (429): get a key",
		retryAfterMs: DEFAULT_SEARCH_PROVIDER_COOLDOWN_MS,
	}));
});
