import { Duration, Option } from "effect";

/**
 * Parses a `Retry-After` header into the time to wait from `nowMillis`.
 *
 * **Details**
 *
 * Accepts both forms RFC 9110 allows: whole delta-seconds, and an HTTP-date. A date in the past
 * is a zero wait. A value in neither form, including a negative number, is ignored.
 *
 * @param header - The header value; none when the response had no `Retry-After`.
 * @param nowMillis - Current time in milliseconds since the Unix epoch.
 * @returns The wait, or none when the header is absent or malformed.
 */
export const parseRetryAfter = (header: Option.Option<string>, nowMillis: number): Option.Option<Duration.Duration> => {
	const value = Option.getOrElse(header, () => "").trim();
	if (value === "") return Option.none();
	if (/^\d+$/.test(value)) return Option.some(Duration.seconds(Number.parseInt(value, 10)));
	// HTTP-dates always contain day and month names; this stops `Date.parse` reading "-5" as a year.
	if (!/[A-Za-z]/.test(value)) return Option.none();
	const date = Date.parse(value);
	return Number.isFinite(date) ? Option.some(Duration.millis(Math.max(0, date - nowMillis))) : Option.none();
};
