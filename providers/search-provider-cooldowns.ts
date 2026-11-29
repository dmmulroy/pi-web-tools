import type { SearchProviderName } from "../types.ts";

export const DEFAULT_SEARCH_PROVIDER_COOLDOWN_MS = 60_000;
export const MAX_SEARCH_PROVIDER_COOLDOWN_MS = 10 * 60_000;

/** Tracks which search providers are temporarily rate limited. */
export class SearchProviderCooldowns {
	readonly #cooldownUntil = new Map<SearchProviderName, number>();

	constructor(private readonly now: () => number = Date.now) {}

	/** Put a provider into cooldown for `retryAfterMs` (default 60s, capped at 10m). */
	markRateLimited(name: SearchProviderName, retryAfterMs: number = DEFAULT_SEARCH_PROVIDER_COOLDOWN_MS): void {
		const cooldownMs = Math.min(Math.max(0, retryAfterMs), MAX_SEARCH_PROVIDER_COOLDOWN_MS);
		this.#cooldownUntil.set(name, this.now() + cooldownMs);
	}

	/**
	 * Return providers that are not cooling down, in priority order. When every provider is
	 * cooling down, return only the one that recovers soonest so callers still make an attempt.
	 */
	order<P extends { readonly name: SearchProviderName }>(providers: readonly P[]): readonly P[] {
		const now = this.now();
		const ready = providers.filter((provider) => this.#until(provider.name) <= now);
		if (ready.length > 0 || providers.length === 0) return ready;

		const soonest = providers.reduce((best, provider) =>
			this.#until(provider.name) < this.#until(best.name) ? provider : best
		);
		return [soonest];
	}

	#until(name: SearchProviderName): number {
		return this.#cooldownUntil.get(name) ?? 0;
	}
}
