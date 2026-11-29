import type { PublicHttpUrl } from "./types.ts";

const GITHUB_CONTENT_HOSTS = new Set(["github.com", "raw.githubusercontent.com", "gist.github.com", "gist.githubusercontent.com"]);

/**
 * Return guidance for a failed webfetch status so the model stops guessing URL variations.
 * Session audits showed most 404s came from guessed GitHub raw paths and branch names.
 */
export function getHttpStatusHint(status: number, url: PublicHttpUrl): string | undefined {
	const host = new URL(url).hostname.toLowerCase();

	if (host === "api.github.com" && (status === 401 || status === 403 || status === 404)) {
		return "GitHub's API needs authentication for private or rate-limited requests; use `gh api` via bash instead.";
	}

	if (status === 404 || status === 410) {
		const base = "This URL may be guessed or outdated. Do not guess variations; use websearch to find the correct URL.";
		if (GITHUB_CONTENT_HOSTS.has(host)) {
			return `${base} For GitHub files, check the default branch (main vs master) and path first, e.g. \`gh api repos/OWNER/REPO/contents/PATH\` or fetch the repository page.`;
		}
		return base;
	}

	if (status === 401 || status === 403) {
		return "The site requires login or blocks automated clients. Retrying will not help; find another source.";
	}

	if (status === 429) {
		return "The site is rate limiting requests. Do not retry it immediately; find another source or wait.";
	}

	return undefined;
}
