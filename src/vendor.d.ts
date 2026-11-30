/** `html-to-text` ships no type declarations; these cover the two functions this package calls. */
declare module "html-to-text" {
	export function convert(html: string, options?: unknown): string;
	export function compile(options?: unknown): (html: string) => string;
}

/** `turndown-plugin-gfm` ships no type declarations; `gfm` is a Turndown plugin. */
declare module "turndown-plugin-gfm" {
	export const gfm: import("turndown").Plugin;
}
