import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

import type { WebToolsRuntime } from "./pi/web-tools-runtime.ts";
import { webFetchToolDefinition } from "./pi/webfetch-tool-definition.ts";
import { webSearchToolDefinition } from "./pi/websearch-tool-definition.ts";

const loadWebToolsRuntime = () => import("./pi/web-tools-runtime.ts");

/**
 * Registers the `webfetch` and `websearch` tools with Pi.
 *
 * **Details**
 *
 * Registration loads only the tools' Effect-free definitions (names, guidance, JSON Schemas,
 * renderers). Effect and the services are imported on the first tool call, and built as the
 * calls need them: loading them at registration added ~200ms to every Pi start. Everything is
 * released when the session shuts down, and a later call loads a fresh runtime.
 * `test/conventions/startup-imports.test.ts` keeps Effect out of this module's import graph.
 */
export default function webToolsExtension(pi: ExtensionAPI): void {
	let runtime: Promise<WebToolsRuntime> | undefined;
	const getRuntime = (): Promise<WebToolsRuntime> => {
		runtime ??= loadWebToolsRuntime().then(
			(module) => module.makeWebToolsRuntime(),
			(error: unknown) => {
				// A failed import is not cached: the next call tries again.
				runtime = undefined;
				throw error;
			},
		);
		return runtime;
	};

	pi.registerTool(
		webFetchToolDefinition(async (...call) => (await getRuntime()).webfetch(...call)),
	);
	pi.registerTool(
		webSearchToolDefinition(async (...call) => (await getRuntime()).websearch(...call)),
	);

	pi.on("session_shutdown", async () => {
		const loaded = runtime;
		runtime = undefined;
		await (await loaded?.catch(() => undefined))?.dispose();
	});
}
