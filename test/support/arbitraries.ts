/** Generators shared by the property tests. */
import { Arbitrary, Schema } from "effect";

const pattern = (expression: RegExp) => Schema.String.check(Schema.isPattern(expression));

/** One DNS label, such as `a1b2`. */
export const DnsLabel = pattern(/^[a-z][a-z0-9]{0,8}$/);

/** Host names under `.example`, such as `ab.c1.example`; they never collide with `localhost`. */
export const HostName = Arbitrary.array(Arbitrary.schema(DnsLabel), { minLength: 1, maxLength: 3 }).pipe(
	Arbitrary.map((labels) => `${labels.join(".")}.example`),
);

/** URL path segments made of characters the URL parser leaves alone. */
export const PathSegments = Arbitrary.array(Arbitrary.schema(pattern(/^[A-Za-z0-9_-]{1,8}$/)), { maxLength: 4 });

/** Text that needs no percent-encoding inside URL userinfo, and is long enough to search for. */
export const Credential = pattern(/^[A-Za-z0-9]{6,16}$/);

/** Scheme spellings the URL parser accepts for HTTP(S). */
export const HttpScheme = Schema.Literals(["http", "https", "HTTP", "Https"]);

/** A credential-free HTTP(S) URL, as text. */
export const PublicUrlText = Arbitrary.all({ scheme: Arbitrary.schema(HttpScheme), host: HostName, path: PathSegments }).pipe(
	Arbitrary.map(({ scheme, host, path }) => `${scheme}://${host}/${path.join("/")}`),
);

/** One byte. */
export const Octet = Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 255 }));

/** One 16-bit IPv6 segment. */
export const Ipv6Segment = Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 0xffff }));

/** Byte chunks, as a streamed response body would arrive. */
export const ByteChunks = Arbitrary.array(
	Arbitrary.array(Arbitrary.schema(Octet), { maxLength: 24 }).pipe(Arbitrary.map((bytes) => Uint8Array.from(bytes))),
	{ maxLength: 8 },
);

/** Single-line text without leading or trailing whitespace, such as a title. */
export const SingleLineText = pattern(/^[A-Za-z0-9][A-Za-z0-9 ,.'-]{0,30}[A-Za-z0-9]$/);
