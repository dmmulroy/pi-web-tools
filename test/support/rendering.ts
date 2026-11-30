/** Helpers for asserting on what the tools draw in Pi's terminal UI. */
import { initTheme } from "@earendil-works/pi-coding-agent";
import type { Text } from "@earendil-works/pi-tui";

import type { RenderTheme } from "../../src/pi/render.ts";

// Pi's own key hint helper reads the global theme, which Pi initializes at startup.
initTheme(undefined, false);

/** A theme that leaves text unstyled, so assertions read plainly. */
export const plainTheme: RenderTheme = {
	fg: (_color, text) => text,
	bold: (text) => text,
};

/** A theme that tags text with its color, for asserting on styling. */
export const taggedTheme: RenderTheme = {
	fg: (color, text) => `<${color}>${text}</${color}>`,
	bold: (text) => `<b>${text}</b>`,
};

/** Renders a component at a wide width and joins its lines, with trailing padding removed. */
export const rendered = (component: Text): string =>
	component
		.render(240)
		.map((line) => line.trimEnd())
		.join("\n");
