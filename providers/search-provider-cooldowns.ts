import type { SearchProviderName } from "../types.ts";

export const DEFAULT_SEARCH_PROVIDER_COOLDOWN_MS = 60_000;
export const MAX_SEARCH_PROVIDER_COOLDOWN_MS = 10 * 60_000;

/** Tracks which search providers are temporarily rate limited. */
export class SearchProviderCooldowns {
	readonly #cooldownUntil = new Map<SearchProviderName, number>();

	constructor(private readonly now: () => number = Date.now) {}

	/**
	 * Put a provider into cooldown for `retryAfterMs` (default 60s, capped at 10m).
	 * Returns the cooldown actually applied, in milliseconds.
	 */
	markRateLimited(name: SearchProviderName, retryAfterMs: number = DEFAULT_SEARCH_PROVIDER_COOLDOWN_MS): number {
		const cooldownMs = Math.min(Math.max(0, retryAfterMs), MAX_SEARCH_PROVIDER_COOLDOWN_MS);
		this.#cooldownUntil.set(name, this.now() + cooldownMs);
		return cooldownMs;
	}

	/** Return the providers that are not cooling down, preserving priority order. */
	ready<P extends { readonly name: SearchProviderName }>(providers: readonly P[]): readonly P[] {
		const now = this.now();
		return providers.filter((provider) => this.#until(provider.name) <= now);
	}

	/** Milliseconds until at least one of `providers` is ready again (0 if one already is). */
	msUntilAnyReady(providers: readonly { readonly name: SearchProviderName }[]): number {
		const now = this.now();
		const remaining = providers.map((provider) => Math.max(0, this.#until(provider.name) - now));
		return remaining.length === 0 ? 0 : Math.min(...remaining);
	}

	#until(name: SearchProviderName): number {
		return this.#cooldownUntil.get(name) ?? 0;
	}
}
