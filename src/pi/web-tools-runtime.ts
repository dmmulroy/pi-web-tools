/**
 * The code that runs `webfetch` and `websearch` calls: Effect, the services, and their runners.
 * `src/index.ts` imports this module on the first tool call, so Pi's startup never loads it.
 */
import { Layer } from "effect";

import { piToolRunner } from "./pi-tool-runner.ts";
import { type WebFetchExecute } from "./webfetch-tool-definition.ts";
import { webFetchTool, webFetchToolLayer } from "./webfetch-tool.ts";
import { type WebSearchExecute } from "./websearch-tool-definition.ts";
import { webSearchTool, webSearchToolLayer } from "./websearch-tool.ts";

/** Runs both tools' calls against one set of services. */
export interface WebToolsRuntime {
	/** Runs one `webfetch` call. */
	readonly webfetch: WebFetchExecute;
	/** Runs one `websearch` call. */
	readonly websearch: WebSearchExecute;
	/** Releases both tools' services. */
	readonly dispose: () => Promise<void>;
}

/**
 * Creates the runtime both tools run on.
 *
 * **Details**
 *
 * Each tool runs against its own service layer, so missing search configuration fails
 * `websearch` calls without affecting `webfetch`. The layers share one memo map, so services
 * both tools use, such as telemetry and the output store, are built once, on the first call
 * that needs them.
 */
export const makeWebToolsRuntime = (): WebToolsRuntime => {
	const memoMap = Layer.makeMemoMapUnsafe();
	const webFetchRunner = piToolRunner(webFetchToolLayer, { memoMap });
	const webSearchRunner = piToolRunner(webSearchToolLayer, { memoMap });
	return {
		webfetch: webFetchTool(webFetchRunner).execute,
		websearch: webSearchTool(webSearchRunner).execute,
		dispose: async () => {
			await Promise.all([webFetchRunner.dispose(), webSearchRunner.dispose()]);
		},
	};
};
