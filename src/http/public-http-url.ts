import { Redacted, Result, Schema } from "effect";

/** Schema for an absolute `http:` or `https:` URL without userinfo credentials, in normalized form. */
export const PublicHttpUrl = Schema.String.pipe(Schema.brand("PublicHttpUrl"));

/** An absolute `http:` or `https:` URL without userinfo credentials, as `URL#toString` writes it. */
export type PublicHttpUrl = typeof PublicHttpUrl.Type;

/**
 * Classified reason a string was not accepted as a {@link PublicHttpUrl}.
 *
 * **Details**
 *
 * `Empty` means the input was blank. `UnsupportedProtocol` means it does not start with `http://`
 * or `https://`. `Invalid` means it is not a parseable URL. `CredentialsUnsupported` means it
 * carries a username or password, which this package never sends.
 */
export type PublicHttpUrlRejectionReason = "Empty" | "UnsupportedProtocol" | "Invalid" | "CredentialsUnsupported";

/**
 * Parses and normalizes a public HTTP(S) URL from text received at a boundary.
 *
 * **Details**
 *
 * Surrounding whitespace is trimmed and the URL is normalized by the platform `URL` parser, so
 * parsing an already parsed URL returns it unchanged. A rejection carries only its reason, never
 * the input, because the input may hold credentials.
 *
 * @param input - Raw URL text, such as a tool argument, a configured endpoint, or a search result link.
 * @returns The normalized URL, or the reason it was rejected.
 */
export const parsePublicHttpUrl = (input: string): Result.Result<PublicHttpUrl, PublicHttpUrlRejectionReason> => {
	const trimmed = input.trim();
	if (trimmed === "") return Result.fail("Empty");
	if (!/^https?:\/\//i.test(trimmed)) return Result.fail("UnsupportedProtocol");
	if (!URL.canParse(trimmed)) return Result.fail("Invalid");
	return publicHttpUrlFromUrl(new URL(trimmed));
};

/**
 * Narrows an already parsed URL to a {@link PublicHttpUrl}.
 *
 * @param url - A parsed URL, such as the target of a redirect.
 * @returns The normalized URL, or `UnsupportedProtocol` or `CredentialsUnsupported` when it is not
 *   a credential-free HTTP(S) URL.
 */
export const publicHttpUrlFromUrl = (url: URL): Result.Result<PublicHttpUrl, PublicHttpUrlRejectionReason> => {
	if (url.protocol !== "http:" && url.protocol !== "https:") return Result.fail("UnsupportedProtocol");
	if (url.username !== "" || url.password !== "") return Result.fail("CredentialsUnsupported");
	return Result.succeed(PublicHttpUrl.make(url.toString()));
};

/**
 * Describes a URL rejection as a short clause for an error message.
 *
 * @returns Text such as `URL must start with http:// or https://`, without trailing punctuation.
 */
export const describePublicHttpUrlRejection = (reason: PublicHttpUrlRejectionReason): string => {
	switch (reason) {
		case "Empty":
			return "URL cannot be empty";
		case "UnsupportedProtocol":
			return "URL must start with http:// or https://";
		case "Invalid":
			return "URL is not a valid web address";
		case "CredentialsUnsupported":
			return "URL credentials (user:password@host) are not supported";
	}
};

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
		return looksLikeCredentialedAbsoluteUrl(trimmed) ? String(Redacted.make(trimmed)) : input;
	}
	const url = new URL(trimmed);
	return url.username !== "" || url.password !== "" ? String(Redacted.make(trimmed)) : url.toString();
};
