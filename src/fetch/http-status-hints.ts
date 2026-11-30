import { Option } from "effect";

import type { PublicHttpUrl } from "../http/public-http-url.ts";

const GITHUB_CONTENT_HOSTS = new Set(["github.com", "raw.githubusercontent.com", "gist.github.com", "gist.githubusercontent.com"]);

/**
 * Returns guidance for a rejected `webfetch` status, so the model stops guessing URL variations.
 *
 * **Details**
 *
 * Session audits showed most 404s came from guessed GitHub raw paths and branch names, so
 * GitHub hosts get specific advice. Statuses without known guidance return none.
 *
 * @param status - HTTP status the site answered with.
 * @param url - URL that answered, after redirects.
 * @returns One or two sentences of advice, or none.
 */
export const httpStatusHint = (status: number, url: PublicHttpUrl): Option.Option<string> => {
	const host = new URL(url).hostname.toLowerCase();

	if (host === "api.github.com" && (status === 401 || status === 403 || status === 404)) {
		return Option.some(
			"GitHub's API needs authentication for private or rate-limited requests; use `gh api` via bash instead.",
		);
	}

	if (status === 404 || status === 410) {
		const base = "This URL may be guessed or outdated. Do not guess variations; use websearch to find the correct URL.";
		return Option.some(
			GITHUB_CONTENT_HOSTS.has(host)
				? `${base} For GitHub files, check the default branch (main vs master) and path first, e.g. \`gh api repos/OWNER/REPO/contents/PATH\` or fetch the repository page.`
				: base,
		);
	}

	if (status === 401 || status === 403) {
		return Option.some("The site requires login or blocks automated clients. Retrying will not help; find another source.");
	}

	if (status === 429) {
		return Option.some("The site is rate limiting requests. Do not retry it immediately; find another source or wait.");
	}

	return Option.none();
};
