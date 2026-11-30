import { ConfigProvider, type Layer } from "effect";

/**
 * Layer that makes configuration read from the given variables, as it reads from `process.env`
 * in production.
 */
export const environmentLayer = (variables: Readonly<Record<string, string>>): Layer.Layer<never> =>
	ConfigProvider.layer(ConfigProvider.fromEnvRecord({ ...variables }));
