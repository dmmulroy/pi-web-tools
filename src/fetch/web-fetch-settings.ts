import { Context, Duration } from "effect";

/** Representations `webfetch` can return a page in. */
export const WEB_FETCH_FORMATS = ["markdown", "text", "html"] as const;

/** A representation `webfetch` can return a page in. */
export type WebFetchFormat = (typeof WEB_FETCH_FORMATS)[number];

/** Limits and defaults that govern every `webfetch` call. */
export interface IWebFetchSettings {
	/** Format returned when a call names none. */
	readonly defaultFormat: WebFetchFormat;
	/** Time one call may take when it names no timeout. */
	readonly defaultTimeout: Duration.Duration;
	/** Largest response body accepted, in bytes. */
	readonly maxResponseBytes: number;
	/** Most redirects followed before a fetch is abandoned. */
	readonly maxRedirects: number;
	/** `User-Agent` sent first; a browser identity, because many sites refuse unknown clients. */
	readonly userAgent: string;
	/** `User-Agent` sent once more when Cloudflare answers the first request with a challenge. */
	readonly fallbackUserAgent: string;
}

/**
 * Contextual `webfetch` settings; the default value is what production runs with.
 *
 * **When to use**
 *
 * Use `Effect.provideService` or `Layer.succeed` with this reference to run a fetch under
 * different limits, such as a small `maxResponseBytes` in a test.
 */
export const WebFetchSettings = Context.Reference<IWebFetchSettings>("pi-web-tools/WebFetchSettings", {
	defaultValue: () => ({
		defaultFormat: "markdown",
		defaultTimeout: Duration.seconds(30),
		maxResponseBytes: 5 * 1024 * 1024,
		maxRedirects: 5,
		userAgent:
			"Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36",
		fallbackUserAgent: "opencode",
	}),
});
