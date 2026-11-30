/**
 * Display formatting for URLs that may carry credentials.
 *
 * Effect-free on purpose: Pi's tool renderers import it at startup (see
 * `test/conventions/startup-imports.test.ts`).
 */

/** What a redacted value is shown as; the same text Effect's `Redacted` prints. */
const REDACTED = "<redacted>";

const looksLikeCredentialedAbsoluteUrl = (input: string): boolean => /^[a-z][a-z0-9+.-]*:\/\/[^/?#\s]*@/i.test(input);

/**
 * Formats URL-like text for display without exposing userinfo credentials.
 *
 * **Details**
 *
 * A URL that carries a username or password, or text that looks like one but does not parse, is
 * shown as `<redacted>`. Other parseable URLs are shown normalized; anything else is shown as is.
 *
 * @param input - Text a user or model supplied as a URL; it may be malformed.
 * @returns Text that is safe to draw in the terminal UI.
 */
export const redactUrlCredentialsForDisplay = (input: string): string => {
	const trimmed = input.trim();
	if (trimmed === "") return input;
	if (!URL.canParse(trimmed)) {
		return looksLikeCredentialedAbsoluteUrl(trimmed) ? REDACTED : input;
	}
	const url = new URL(trimmed);
	return url.username !== "" || url.password !== "" ? REDACTED : url.toString();
};
