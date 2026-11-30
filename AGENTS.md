# Pi Web Tools

A Pi extension that adds `webfetch` and `websearch`, written with Effect 4 (`effect` 4.x).

Read [`docs/architecture.md`](docs/architecture.md) before changing code, and
[`docs/debugging-with-traces.md`](docs/debugging-with-traces.md) before debugging.
Effect 4 drifts from training data: before writing code against it, read the installed source and
`node_modules/effect/AGENTS.md`.

## Guardrails

- Parse external data with `Schema` at the boundary it enters, and pass only parsed values inward.
- Preserve SSRF protection (every redirect hop goes through `PublicWebAddressGuard`), URL credential
  redaction, response size limits, and output truncation. Each has tests that must keep passing.
- Model expected failures as `Data.TaggedError` classes with `operation`, `reason`, and a `message`
  that is safe to show the model and ends with what to do next. Translate them with
  `Effect.catchTag`/`Effect.catchTags`, never a catch-all.
- Errors become thrown `Error`s only in `src/pi/pi-tool-runner.ts`, which is how Pi marks a tool
  call as failed.
- Never put secrets or user content in error messages, logs, or span attributes. Wrap every request
  to a third party in `withPrivateHttpTelemetry`.
- Put runtime libraries in `dependencies` and Pi host packages in `peerDependencies`. Import
  `@effect/platform-node` modules by subpath (`@effect/platform-node/NodeDns`); its index pulls in
  undici, ws, and redis and slows Pi's startup.
- Pi's startup loads no Effect: `src/index.ts` registers the Effect-free `*-tool-definition.ts`
  (name, guidance, plain-data JSON Schema, renderers) and imports `pi/web-tools-runtime.ts` on the
  first call. Renderers run synchronously, so they stay Effect-free; a parameter change goes in the
  Effect Schema and the JSON Schema, which a test keeps equal. Heavy libraries (HTML converters,
  `unpdf`) load on first use within the runtime too. `test/conventions/startup-imports.test.ts`
  enforces all of it.
- Source must stay runnable by Node's type stripping and Pi's jiti loader: no enums, namespaces, or
  parameter properties, and relative imports end in `.ts`.

## Conventions

- One service per file, named for its capability, in this order: `I<Name>` interface,
  `Context.Service` class, `make<Name>`, `<name>LayerWithoutDependencies`, `<name>Layer`.
- Import stable Effect modules from `"effect"` and others from their entrypoint, such as
  `"effect/http"`.
- Optional values are `Option` inside the code; `null`, `undefined`, and optional properties appear
  only where Pi or a provider defines the shape.
- Every exported declaration has JSDoc; `test/conventions/export-jsdoc.test.ts` enforces it.

## Validation

Run `npm run check` (type check, then tests) after changes, and report it as passing only when its
exit code was `0`. Tests use `@effect/vitest`; write property tests with `it.prop` or
`it.effect.prop` when a rule should hold for all inputs. To see what a change does against the real
network, run `npm run trace -- webfetch <url>` or `npm run trace -- websearch <query>`.
