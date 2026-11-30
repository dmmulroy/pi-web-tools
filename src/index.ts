import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Layer } from "effect";

import { piToolRunner } from "./pi/pi-tool-runner.ts";
import { webFetchTool, webFetchToolLayer } from "./pi/webfetch-tool.ts";
import { webSearchTool, webSearchToolLayer } from "./pi/websearch-tool.ts";

/**
 * Registers the `webfetch` and `websearch` tools with Pi.
 *
 * **Details**
 *
 * Each tool runs against its own service layer, so missing search configuration fails
 * `websearch` calls without affecting `webfetch`. The layers share one memo map, so services
 * both tools use, such as telemetry and the output store, are built once. Nothing is built
 * until a tool is first called, and everything is released when the session shuts down.
 */
export default function webToolsExtension(pi: ExtensionAPI): void {
	const memoMap = Layer.makeMemoMapUnsafe();
	const webFetchRunner = piToolRunner(webFetchToolLayer, { memoMap });
	const webSearchRunner = piToolRunner(webSearchToolLayer, { memoMap });

	pi.registerTool(webFetchTool(webFetchRunner));
	pi.registerTool(webSearchTool(webSearchRunner));

	pi.on("session_shutdown", async () => {
		await Promise.all([webFetchRunner.dispose(), webSearchRunner.dispose()]);
	});
}
