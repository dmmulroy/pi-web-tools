import { assert, describe, it } from "@effect/vitest";
import { Arbitrary, Effect, Exit, Layer, Schema } from "effect";
import { NetAddress } from "effect/net";

import {
	isPublicInternetAddress,
	PublicWebAddressGuard,
	publicWebAddressGuardLayerWithoutDependencies,
} from "../../src/fetch/public-web-address-guard.ts";
import { DnsLabel, Ipv6Segment, Octet } from "../support/arbitraries.ts";
import { PUBLIC_TEST_ADDRESS, staticDnsLayer } from "../support/fake-web.ts";

const guardLayer = (hosts: Readonly<Record<string, ReadonlyArray<string>>>) =>
	publicWebAddressGuardLayerWithoutDependencies.pipe(Layer.provide(staticDnsLayer(hosts)));

const assertPublic = (url: string) => Effect.flatMap(PublicWebAddressGuard, (guard) => guard.assertPublic(new URL(url)));

const isPublic = (address: string): boolean => isPublicInternetAddress(NetAddress.ipFromStringUnsafe(address));

/**
 * The private-range check this package shipped before it used `effect/net`, kept as an oracle:
 * the guard must never allow an IPv4 address the old check blocked.
 */
const previouslyBlockedIpv4 = ([a, b]: readonly [number, number, number, number]): boolean =>
	a === 10 ||
	a === 127 ||
	a === 0 ||
	(a === 169 && b === 254) ||
	(a === 192 && b === 168) ||
	(a === 172 && b >= 16 && b <= 31) ||
	(a === 100 && b >= 64 && b <= 127);

const Ipv4Octets = Schema.Tuple([Octet, Octet, Octet, Octet]);

const dotted = (octets: readonly [number, number, number, number]): string => octets.join(".");

describe("isPublicInternetAddress", () => {
	it("blocks loopback, private, link-local, and other non-public IPv4 ranges", () => {
		for (const address of [
			"127.0.0.1",
			"10.0.0.5",
			"192.168.1.20",
			"172.20.0.1",
			"169.254.169.254",
			"100.64.0.1",
			"0.0.0.0",
			"198.18.0.1",
			"224.0.0.1",
			"255.255.255.255",
		]) {
			assert.isFalse(isPublic(address), address);
		}
	});

	it("blocks non-public IPv6 addresses, including IPv4 addresses written as IPv6", () => {
		for (const address of [
			"::1",
			"::",
			"fc00::1",
			"fd12:3456::1",
			"fe80::1",
			"ff02::1",
			"::ffff:127.0.0.1",
			"::ffff:7f00:1",
			"0:0:0:0:0:ffff:7f00:1",
			"::ffff:a00:1",
			"::ffff:c0a8:114",
			"::127.0.0.1",
			"::7f00:1",
			"64:ff9b::10.0.0.1",
		]) {
			assert.isFalse(isPublic(address), address);
		}
	});

	it("allows public addresses in every notation", () => {
		for (const address of ["8.8.8.8", "93.184.216.34", "172.32.0.1", "::ffff:808:808", "2606:4700:4700::1111", "64:ff9b::8.8.8.8"]) {
			assert.isTrue(isPublic(address), address);
		}
	});

	it.prop("never allows an IPv4 address the previous implementation blocked", [Ipv4Octets], ([octets]) => {
		if (previouslyBlockedIpv4(octets)) assert.isFalse(isPublic(dotted(octets)), dotted(octets));
	});

	it.prop(
		"blocks every address in the private and loopback ranges",
		{
			range: Schema.Literals(["10", "127", "192.168", "169.254"]),
			tail: Schema.Tuple([Octet, Octet, Octet]),
			privateB: Schema.Int.check(Schema.isBetween({ minimum: 16, maximum: 31 })),
			sharedB: Schema.Int.check(Schema.isBetween({ minimum: 64, maximum: 127 })),
		},
		({ range, tail, privateB, sharedB }) => {
			const [x, y, z] = tail;
			const address = range.includes(".") ? `${range}.${y}.${z}` : `${range}.${x}.${y}.${z}`;
			assert.isFalse(isPublic(address), address);
			assert.isFalse(isPublic(`172.${privateB}.${y}.${z}`));
			assert.isFalse(isPublic(`100.${sharedB}.${y}.${z}`));
		},
	);

	it.prop(
		"judges an IPv4-mapped or NAT64 IPv6 address exactly as the IPv4 address it carries",
		[Ipv4Octets],
		([octets]) => {
			const verdict = isPublic(dotted(octets));
			assert.strictEqual(isPublic(`::ffff:${dotted(octets)}`), verdict, "IPv4-mapped");
			assert.strictEqual(isPublic(`64:ff9b::${dotted(octets)}`), verdict, "NAT64");
		},
	);

	it.prop(
		"blocks every unique-local, link-local, and multicast IPv6 address",
		{
			prefix: Schema.Literals(["fc", "fd", "fe8", "fe9", "fea", "feb", "ff"]),
			segments: Schema.Tuple([Ipv6Segment, Ipv6Segment, Ipv6Segment]),
		},
		({ prefix, segments }) => {
			const first = prefix.padEnd(4, "0");
			const address = `${first}:${segments.map((segment) => segment.toString(16)).join(":")}::1`;
			assert.isFalse(isPublic(address), address);
		},
	);
});

describe("PublicWebAddressGuard", () => {
	it.effect("refuses localhost by name, in any spelling, without consulting DNS", () =>
		Effect.gen(function* () {
			for (const url of ["http://localhost/", "http://LOCALHOST:8080/", "http://api.localhost/", "http://localhost./"]) {
				const error = yield* Effect.flip(assertPublic(url));
				assert.strictEqual(error.reason, "LocalHostname", url);
			}
		}).pipe(Effect.provide(guardLayer({}))),
	);

	it.effect("refuses private IP literals, including bracketed and numeric forms the URL parser normalizes", () =>
		Effect.gen(function* () {
			for (const url of [
				"http://127.0.0.1/",
				"http://[::1]/",
				"http://[::ffff:127.0.0.1]/",
				"http://2130706433/",
				"http://0x7f.1/",
				"http://169.254.169.254/latest/meta-data/",
			]) {
				const error = yield* Effect.flip(assertPublic(url));
				assert.strictEqual(error.reason, "PrivateAddress", url);
			}
		}).pipe(Effect.provide(guardLayer({}))),
	);

	it.effect("refuses a host name when any address it resolves to is private", () =>
		Effect.gen(function* () {
			const error = yield* Effect.flip(assertPublic("https://rebind.example/"));
			assert.strictEqual(error.reason, "ResolvesToPrivateAddress");
			assert.strictEqual(error.host, "rebind.example");
			assert.include(error.message, "rebind.example");
		}).pipe(Effect.provide(guardLayer({ "rebind.example": [PUBLIC_TEST_ADDRESS, "10.0.0.5"] }))),
	);

	it.effect("allows public literals and host names that resolve to public addresses", () =>
		Effect.gen(function* () {
			yield* assertPublic("https://8.8.8.8/");
			yield* assertPublic("https://public.example/path");
		}).pipe(Effect.provide(guardLayer({ "public.example": [PUBLIC_TEST_ADDRESS, "2606:4700:4700::1111"] }))),
	);

	it.effect("allows a host name DNS cannot resolve, leaving the failure to the request", () =>
		Effect.gen(function* () {
			const exit = yield* Effect.exit(assertPublic("https://unresolvable.example/"));
			assert.isTrue(Exit.isSuccess(exit));
		}).pipe(Effect.provide(guardLayer({}))),
	);

	it.effect.prop(
		"refuses any host whose resolution includes a private address, wherever it appears",
		{
			label: DnsLabel,
			publicBefore: Arbitrary.array(Arbitrary.Constant(PUBLIC_TEST_ADDRESS), { maxLength: 3 }),
			publicAfter: Arbitrary.array(Arbitrary.Constant("8.8.4.4"), { maxLength: 3 }),
			privateAddress: Schema.Literals(["10.1.2.3", "127.0.0.1", "192.168.0.1", "fd00::1", "::ffff:10.0.0.1"]),
		},
		({ label, publicBefore, publicAfter, privateAddress }) =>
			Effect.gen(function* () {
				const host = `${label}.example`;
				const error = yield* Effect.flip(assertPublic(`https://${host}/`)).pipe(
					Effect.provide(guardLayer({ [host]: [...publicBefore, privateAddress, ...publicAfter] })),
				);
				assert.strictEqual(error.reason, "ResolvesToPrivateAddress");
			}),
	);
});
