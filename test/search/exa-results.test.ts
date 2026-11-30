import { assert, describe, it } from "@effect/vitest";
import { Arbitrary, Option, Schema } from "effect";

import { parseExaSearchText } from "../../src/search/exa-results.ts";
import { HostName, PathSegments, SingleLineText } from "../support/arbitraries.ts";
import { EXA_RESULTS_TEXT, searchResult } from "../support/search-fixtures.ts";

const LEGACY_EXA_RESULTS_TEXT = [
	"Title: Example Domain",
	"URL: https://example.com/",
	"Text: Example Domain",
	"",
	"# Example Domain",
	"",
	"This domain is for use in documentation examples without needing permission.",
	"",
	"Title: Another Example",
	"Published Date: 2024-01-01T00:00:00.000Z",
	"URL: https://example.org/",
	"Text: Another Example",
	"",
	"Useful secondary snippet.",
].join("\n");

/** A result as Exa would list it: a title, a link, and one line of highlight text. */
const ListedResult: Arbitrary.Arbitrary<ListedResult> = Arbitrary.all({
	title: Arbitrary.schema(SingleLineText),
	host: HostName,
	path: PathSegments,
	highlight: Arbitrary.schema(SingleLineText),
	published: Arbitrary.schema(Schema.Literals(["N/A", "2026-03-18T20:14:02.561Z"])),
});

interface ListedResult {
	readonly title: string;
	readonly host: string;
	readonly path: ReadonlyArray<string>;
	readonly highlight: string;
	readonly published: string;
}

const exaSection = (result: ListedResult): string =>
	[
		`Title: ${result.title}`,
		`URL: https://${result.host}/${result.path.join("/")}`,
		`Published: ${result.published}`,
		"Author: N/A",
		"Highlights:",
		result.title,
		"",
		`Summary. ${result.highlight}`,
	].join("\n");

describe("parseExaSearchText", () => {
	it("reads the legacy Title/URL/Text format", () => {
		const parsed = parseExaSearchText(LEGACY_EXA_RESULTS_TEXT);

		assert.deepStrictEqual(parsed.results, [
			searchResult("Example Domain", "https://example.com/", {
				snippet: Option.some("This domain is for use in documentation examples without needing permission."),
			}),
			searchResult("Another Example", "https://example.org/", {
				snippet: Option.some("Useful secondary snippet."),
				publishedAt: Option.some("2024-01-01T00:00:00.000Z"),
			}),
		]);
		assert.strictEqual(parsed.discardedSections, 0);
		assert.isFalse(parsed.explicitNoResults);
	});

	it("reads the current Highlights format, dropping N/A metadata and the repeated title", () => {
		const parsed = parseExaSearchText(EXA_RESULTS_TEXT);

		assert.deepStrictEqual(parsed.results, [
			searchResult("Cloudflare Testing - Hono", "https://hono.dev/examples/cloudflare-vitest", {
				snippet: Option.some("Use env from cloudflare:test with app.request()."),
			}),
			searchResult(
				"Test APIs · Cloudflare Workers docs",
				"https://developers.cloudflare.com/workers/testing/vitest-integration/test-apis/",
				{ snippet: Option.some("fetchMock.disableNetConnect()"), publishedAt: Option.some("2026-03-18T20:14:02.561Z") },
			),
		]);
	});

	it("reads source, author, and score metadata", () => {
		const parsed = parseExaSearchText(
			["Title: Scored", "URL: https://example.com/a", "Author: Ada Lovelace", "Score: 0.87", "Text: body"].join("\n"),
		);

		assert.deepStrictEqual(parsed.results[0]?.source, Option.some("Ada Lovelace"));
		assert.deepStrictEqual(parsed.results[0]?.score, Option.some(0.87));
	});

	it("cuts a long snippet to 280 characters with an ellipsis", () => {
		const parsed = parseExaSearchText(`Title: Long\nURL: https://example.com/\nText: ${"word ".repeat(200)}`);

		const snippet = Option.getOrThrow(Option.flatMap(Option.fromNullishOr(parsed.results[0]), (result) => result.snippet));
		assert.isAtMost(snippet.length, 280);
		assert.isTrue(snippet.endsWith("..."));
	});

	it("drops and counts sections without a public HTTP(S) URL", () => {
		const parsed = parseExaSearchText(
			[
				"Title: Missing URL",
				"Text: no url here",
				"",
				"Title: Bad URL",
				"URL: file:///tmp/example",
				"Text: bad url",
				"",
				"Title: Credentialed URL",
				"URL: https://user:pass@example.com/secret",
				"Text: bad credentials",
				"",
				"Title: Good URL",
				"URL: https://example.net/path",
				"Text: useful",
			].join("\n"),
		);

		assert.deepStrictEqual(
			parsed.results.map((result) => result.url),
			["https://example.net/path"],
		);
		assert.strictEqual(parsed.discardedSections, 3);
	});

	it("recognizes empty text and explicit no-results text", () => {
		for (const text of ["", "   ", "No results found for this query.", "There were no relevant results."]) {
			const parsed = parseExaSearchText(text);
			assert.deepStrictEqual(parsed.results, [], text);
			assert.isTrue(parsed.explicitNoResults, text);
		}
	});

	it("does not mistake unrecognized text for an explicit empty answer", () => {
		const parsed = parseExaSearchText("<html><body>Service Unavailable</body></html>");

		assert.deepStrictEqual(parsed.results, []);
		assert.isFalse(parsed.explicitNoResults);
	});

	it.prop(
		"recovers the title, URL, and date of every result Exa lists, in order",
		[Arbitrary.array(ListedResult, { minLength: 1, maxLength: 6 })],
		([listed]) => {
			const parsed = parseExaSearchText(`Search Time: 12.3ms\n\n${listed.map(exaSection).join("\n\n---\n\n")}`);

			assert.strictEqual(parsed.discardedSections, 0);
			assert.deepStrictEqual(
				parsed.results.map((result) => ({
					title: result.title,
					url: String(result.url),
					publishedAt: Option.getOrElse(result.publishedAt, () => "N/A"),
				})),
				listed.map((result) => ({
					title: result.title,
					url: new URL(`https://${result.host}/${result.path.join("/")}`).toString(),
					publishedAt: result.published,
				})),
			);
			for (const [index, result] of parsed.results.entries()) {
				// Snippets have runs of spaces collapsed to one.
				const highlight = (listed[index]?.highlight ?? "missing").replace(/ +/g, " ");
				assert.include(Option.getOrElse(result.snippet, () => ""), highlight);
			}
		},
	);

	it.prop("never throws and never returns a result without an http(s) URL", [Schema.String], ([text]) => {
		for (const result of parseExaSearchText(text).results) {
			assert.match(result.url, /^https?:\/\//);
		}
	});
});
