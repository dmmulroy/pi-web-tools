import * as NodeDns from "@effect/platform-node/NodeDns";
import { Context, Data, Effect, Layer, Option, Result } from "effect";
import { Dns, IpNetwork, NetAddress } from "effect/net";

/**
 * Classified reason a URL's host was refused.
 *
 * **Details**
 *
 * `LocalHostname` means the host is `localhost` or a name under it. `PrivateAddress` means the
 * host is an IP literal outside the public internet. `ResolvesToPrivateAddress` means DNS
 * answered the host name with at least one such address.
 */
export type PublicWebAddressBlockedReason = "LocalHostname" | "PrivateAddress" | "ResolvesToPrivateAddress";

/** Typed failure raised when a URL points at this machine or a private network. */
export class PublicWebAddressBlockedError extends Data.TaggedError("PublicWebAddressBlockedError")<{
	/** Operation that failed. */
	readonly operation: "assertPublicWebAddress";
	/** Classified reason the host was refused. */
	readonly reason: PublicWebAddressBlockedReason;
	/** Host that was refused, as written in the URL. */
	readonly host: string;
	/** Searchable description of the refusal, ending with what to do next; safe to show the model. */
	readonly message: string;
}> {}

const NEXT_STEP = "webfetch only reaches the public internet; use a public URL, or a local tool for local services.";

const blocked = (reason: PublicWebAddressBlockedReason, host: string): PublicWebAddressBlockedError => {
	switch (reason) {
		case "LocalHostname":
			return new PublicWebAddressBlockedError({
				operation: "assertPublicWebAddress",
				reason,
				host,
				message: `Blocked private or local host ${host}. ${NEXT_STEP}`,
			});
		case "PrivateAddress":
			return new PublicWebAddressBlockedError({
				operation: "assertPublicWebAddress",
				reason,
				host,
				message: `Blocked private or local IP address ${host}. ${NEXT_STEP}`,
			});
		case "ResolvesToPrivateAddress":
			return new PublicWebAddressBlockedError({
				operation: "assertPublicWebAddress",
				reason,
				host,
				message: `Blocked host ${host} because it resolves to a private or local IP address. ${NEXT_STEP}`,
			});
	}
};

/**
 * Address ranges that are never the public internet.
 *
 * **Details**
 *
 * IPv4: "this network", RFC 1918 private use, carrier-grade NAT, loopback, link-local, IETF
 * protocol assignments, benchmarking, multicast, and reserved space including broadcast. IPv6:
 * the unspecified address, loopback, and deprecated IPv4-compatible addresses (all inside
 * `::/96`), unique-local, link-local, and multicast.
 */
const NON_PUBLIC_NETWORKS: ReadonlyArray<IpNetwork.IpNetwork> = [
	"0.0.0.0/8",
	"10.0.0.0/8",
	"100.64.0.0/10",
	"127.0.0.0/8",
	"169.254.0.0/16",
	"172.16.0.0/12",
	"192.0.0.0/24",
	"192.168.0.0/16",
	"198.18.0.0/15",
	"224.0.0.0/4",
	"240.0.0.0/4",
	"::/96",
	"fc00::/7",
	"fe80::/10",
	"ff00::/8",
].map(IpNetwork.fromStringUnsafe);

/** NAT64 well-known prefix (RFC 6052); the last 32 bits are the IPv4 address being reached. */
const NAT64_NETWORK = IpNetwork.fromStringUnsafe("64:ff9b::/96");

const ipv4EmbeddedInNat64 = (address: NetAddress.IpAddress): Option.Option<NetAddress.Ipv4Address> => {
	if (!NetAddress.isIpv6Address(address) || !IpNetwork.contains(NAT64_NETWORK, address)) return Option.none();
	const lastFourOctets = Uint8Array.from(NetAddress.ipv6ToOctets(address).slice(12));
	return Result.getSuccess(NetAddress.ipv4FromInput(lastFourOctets));
};

/**
 * Decides whether an IP address is on the public internet.
 *
 * **Details**
 *
 * An IPv4-mapped IPv6 address (`::ffff:a.b.c.d`) and a NAT64 address (`64:ff9b::a.b.c.d`) are
 * judged by the IPv4 address they carry.
 *
 * @returns `false` for loopback, private, link-local, carrier-grade NAT, multicast, reserved,
 *   and unspecified addresses; `true` otherwise.
 */
export const isPublicInternetAddress = (address: NetAddress.IpAddress): boolean => {
	const canonical = NetAddress.toCanonical(address);
	const embedded = ipv4EmbeddedInNat64(canonical);
	if (Option.isSome(embedded)) return isPublicInternetAddress(embedded.value);
	return !NON_PUBLIC_NETWORKS.some((network) => IpNetwork.contains(network, canonical));
};

const withoutIpv6Brackets = (hostname: string): string => hostname.replace(/^\[/, "").replace(/\]$/, "");

const isLocalHostname = (hostname: string): boolean => {
	const name = hostname.replace(/\.$/, "");
	return name === "localhost" || name.endsWith(".localhost");
};

/** Service interface of {@link PublicWebAddressGuard}. */
export interface IPublicWebAddressGuard {
	/**
	 * Checks that a URL's host is on the public internet before a request is sent to it.
	 *
	 * **Details**
	 *
	 * An IP literal is judged directly. A host name is refused when it is `localhost`, or when
	 * any address DNS returns for it is not public. A name DNS cannot resolve is allowed, so the
	 * request itself reports the connection failure.
	 *
	 * **Gotchas**
	 *
	 * The HTTP client resolves the name again when it connects. A DNS server that answers the two
	 * lookups differently (DNS rebinding) is not detected.
	 *
	 * @returns Nothing, or fails with `PublicWebAddressBlockedError`.
	 */
	readonly assertPublic: (url: URL) => Effect.Effect<void, PublicWebAddressBlockedError>;
}

/** Service that keeps `webfetch` away from this machine and private networks (SSRF protection). */
export class PublicWebAddressGuard extends Context.Service<PublicWebAddressGuard, IPublicWebAddressGuard>()(
	"pi-web-tools/PublicWebAddressGuard",
) {}

/**
 * Constructs the address guard over the contextual `Dns` resolver.
 *
 * @returns The guard; constructing it never fails.
 */
export const makePublicWebAddressGuard = Effect.gen(function* () {
	const dns = yield* Dns.Dns;

	return PublicWebAddressGuard.of({
		assertPublic: Effect.fn("PublicWebAddressGuard.assertPublic")(function* (url: URL) {
			const host = withoutIpv6Brackets(url.hostname).toLowerCase();
			yield* Effect.annotateCurrentSpan({ "server.address": host });
			if (isLocalHostname(host)) return yield* blocked("LocalHostname", host);

			const literal = NetAddress.ipFromString(host);
			if (Result.isSuccess(literal)) {
				if (!isPublicInternetAddress(literal.success)) return yield* blocked("PrivateAddress", host);
				return;
			}

			const resolved = yield* dns.lookup(host).pipe(
				Effect.map(Option.some),
				// The request will fail on its own when the name does not resolve; that failure
				// is the useful one to report.
				Effect.catchTag("DnsError", () => Effect.succeedNone),
			);
			if (Option.isSome(resolved) && !resolved.value.every(isPublicInternetAddress)) {
				return yield* blocked("ResolvesToPrivateAddress", host);
			}
		}),
	});
});

/** Layer that provides the address guard without selecting a DNS resolver. */
export const publicWebAddressGuardLayerWithoutDependencies = Layer.effect(
	PublicWebAddressGuard,
	makePublicWebAddressGuard,
);

/** Layer that provides the address guard over the operating system's resolver. */
export const publicWebAddressGuardLayer = publicWebAddressGuardLayerWithoutDependencies.pipe(
	Layer.provide(NodeDns.layer),
);
