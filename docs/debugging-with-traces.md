# Debugging with traces

Every tool call is one trace. Each service method is a span, each outbound HTTP request is a
span, and every failure is recorded on the span that raised it. Reading the trace is the fastest
way to see what a call did: which redirects it followed, which address checks ran, which search
provider answered, and where the time went.

Tracing is off unless a collector is configured, and costs nothing when off.

## One call, from the command line

`npm run trace` runs a real tool call through the production services and prints its span tree.
It captures telemetry in process, so no collector needs to be running. Some attributes are left
out of this example to keep it narrow.

```console
$ npm run trace -- webfetch http://github.com/effect-ts
WebFetchTool.execute 686ms  webfetch.format=markdown webfetch.timeout_seconds=30
├─ PageFetcher.fetch 684ms  content.kind=html content.mime=text/html
│  ├─ PublicWebClient.get 633ms  http.response.status_code=200 http.response.body.size=235374
│  │  ├─ PublicWebAddressGuard.assertPublic 36ms  server.address=github.com
│  │  ├─ GET 78ms  url.full=http://github.com/effect-ts http.response.status_code=301
│  │  ├─ PublicWebAddressGuard.assertPublic 2.14ms  server.address=github.com
│  │  └─ GET 460ms  url.full=https://github.com/effect-ts http.response.status_code=200
│  └─ PageFetcher.convertText 51ms  content.kind=html format=markdown
└─ fitTextToModelOutputLimits 0.16ms
```

The argument is the tool's `url` or `query`, or a JSON object of arguments:

```sh
npm run trace -- webfetch '{"url":"https://example.com","format":"text","timeout":5}'
npm run trace -- websearch "effect typescript"
npm run trace -- websearch '{"query":"effect","maxResults":3}' --max-output 2000
```

After the tree it prints the tool result and details, or the typed failure with all of its
fields. `websearch` uses the `PI_WEB_TOOLS_*` variables of the current shell.

Reading the tree:

- `✗ message` marks a span that failed, with the failure's message.
- `⊘ interrupted` marks a span that was cut short by a timeout or cancellation.
- A `GET` or `POST` span is one request on the wire. A 4xx or 5xx response marks that span failed
  even when the tool then recovers, as it does for a Cloudflare challenge.

## A real Pi session

Start the collector, then start Pi with the variable it prints:

```sh
npm run trace:collect                       # listens on 127.0.0.1:4318
PI_WEB_TOOLS_OTLP_ENDPOINT=http://127.0.0.1:4318 pi -e .
```

The collector prints each trace as a tree when its root span arrives, and appends every raw
OTLP/JSON export to `.traces/traces.jsonl` and `.traces/logs.jsonl`. Options: `--port`, `--dir`.
Spans are exported once a second and when the session shuts down.

Any OTLP/HTTP collector works in place of the bundled one; the endpoint is its base URL, and
`/v1/traces` and `/v1/logs` are appended.

## What is and is not recorded

- Query string values are recorded as `REDACTED`, because fetched URLs can be signed and a search
  endpoint can carry an API key. Hosts and paths are recorded.
- Search queries are not recorded, only their length.
- API keys, `Authorization` headers, and response bodies are never recorded.
- No trace headers are sent to fetched sites or search providers.

## Adding spans

Write service methods with `Effect.fn("Service.method")`, which creates the span. Add facts that
help explain a call with `Effect.annotateCurrentSpan`, using OpenTelemetry attribute names where
one exists (`http.response.status_code`, `server.address`). `Effect.fnUntraced` is for helpers
that are not worth a span of their own.

In tests, provide `capturedTelemetryLayer` from `tools/in-process-telemetry.ts` and read
`CapturedTelemetry.spans` to assert on what a call recorded;
`test/observability/web-tools-telemetry.test.ts` has examples.
