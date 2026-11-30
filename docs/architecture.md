# Architecture

`pi-web-tools` is a Pi extension with two tools. `webfetch` fetches one public URL and returns
it as Markdown, text, HTML source, PDF text, or an image. `websearch` searches through an Exa or
Parallel MCP endpoint. Everything is written with Effect 4: services are `Context.Service`
classes wired with `Layer`s, failures are typed, and cancellation is fiber interruption.

## Layout

```text
src/
├── index.ts                 # Pi entry: registers the Effect-free definitions; loads the runtime on first call
├── pi/                      # the Pi boundary; the only code that imports Pi packages
│   ├── webfetch-tool-definition.ts  # Effect-free: name, guidance, JSON Schema, renderers
│   ├── websearch-tool-definition.ts # Effect-free: name, guidance, JSON Schema, renderers
│   ├── web-tools-runtime.ts #   loaded on first call: one runner per tool, shared memo map
│   ├── pi-tool-runner.ts    #   ManagedRuntime bridge: Exit → result, or thrown Error
│   ├── pi-tool-arguments.ts #   Schema → JSON Schema parameters, and argument decoding
│   ├── webfetch-tool.ts     #   executeWebFetch, its argument Schema, production layer
│   ├── websearch-tool.ts    #   executeWebSearch, its argument Schema, production layer
│   ├── model-text-output.ts #   truncation to Pi's output limits
│   ├── tool-output-store.ts #   ToolOutputStore: saves full output to a temp file
│   ├── tool-deadline.ts     #   per-call time limit
│   └── render.ts            #   Effect-free rendering helpers and the call-preview reader
├── fetch/
│   ├── page-fetcher.ts            # PageFetcher: fetch + convert to text or image
│   ├── public-web-client.ts       # PublicWebClient: guarded redirects, size limit, UA fallback
│   ├── public-web-address-guard.ts# PublicWebAddressGuard: SSRF protection
│   ├── pdf-text-extractor.ts      # PdfTextExtractor (unpdf)
│   ├── html.ts                    # HTML → Markdown / text (pure)
│   ├── http-status-hints.ts       # guidance for 404, 401/403, 429 (pure)
│   └── web-fetch-settings.ts      # WebFetchSettings reference
├── search/
│   ├── web-searcher.ts                # WebSearcher: failover across backends
│   ├── search-backends.ts             # SearchBackends: the configured backends, in order
│   ├── exa-search-backend.ts          # Exa: request arguments + text results
│   ├── parallel-search-backend.ts     # Parallel: request arguments + structured results
│   ├── search-provider-mcp-client.ts  # SearchProviderMcpClient: MCP tools/call over HTTP
│   ├── search-provider-cooldowns.ts   # SearchProviderCooldowns: rate-limit cooldown state
│   ├── search-provider.ts             # the provider contract and its errors
│   ├── web-search-settings.ts         # WebSearchSettings, read from the environment
│   ├── mcp-tool-call.ts               # MCP request/response codec (pure)
│   ├── exa-results.ts                 # Exa's text result format (pure)
│   └── retry-after.ts                 # Retry-After header (pure)
├── http/                    # shared by fetch and search
│   ├── public-http-url.ts         # PublicHttpUrl brand and parser
│   ├── bounded-response-body.ts   # read a body with a size limit
│   ├── content-type.ts            # Content-Type parsing and text decoding
│   └── private-http-telemetry.ts  # no trace headers out, no query values in spans
└── observability/
    └── web-tools-telemetry.ts     # OTLP export when PI_WEB_TOOLS_OTLP_ENDPOINT is set
tools/                       # trace collector and trace runner (see debugging-with-traces.md)
test/                        # mirrors src/, plus support/ and conventions/
```

## Services

```mermaid
flowchart TD
    index["index.ts"] -. "import() on first call" .-> runtime["web-tools-runtime.ts"]
    runtime --> fetchRunner["piToolRunner(webFetchToolLayer)"]
    runtime --> searchRunner["piToolRunner(webSearchToolLayer)"]
    fetchRunner --> PageFetcher
    fetchRunner --> ToolOutputStore
    searchRunner --> WebSearcher
    searchRunner --> WebSearchSettings
    searchRunner --> ToolOutputStore
    PageFetcher --> PublicWebClient
    PageFetcher --> PdfTextExtractor
    PublicWebClient --> PublicWebAddressGuard
    PublicWebClient --> HttpClient["HttpClient (fetch)"]
    PublicWebAddressGuard --> Dns["Dns (OS resolver)"]
    WebSearcher --> SearchBackends
    WebSearcher --> SearchProviderCooldowns
    SearchBackends --> WebSearchSettings
    SearchBackends --> SearchProviderMcpClient
    SearchProviderMcpClient --> HttpClient
    ToolOutputStore --> FileSystem["FileSystem + Path"]
```

Each tool has its own layer and its own `ManagedRuntime`, created by `piToolRunner`. The two
share a memo map, so layers both use (telemetry, the output store, the HTTP client) are built
once. This split is deliberate: `webSearchToolLayer` fails to build when no search endpoint is
configured, and that must not take `webfetch` down with it.

Nothing is built until a tool is first called. A runner's services then live until
`session_shutdown`, which is what makes provider cooldowns last across calls.

## One call

```text
tool.execute(id, rawArguments, signal, onUpdate)          # Pi calls this
  runner.run(executeWebFetch(rawArguments, onUpdate), { signal, ... })
    decode arguments with Schema            → ToolArgumentsInvalidError
    parse the URL                           → ToolArgumentsInvalidError
    send one progress update
    PageFetcher.fetch                       → PageFetchError
      PublicWebClient.get
        for each redirect hop:
          PublicWebAddressGuard.assertPublic → PublicWebAddressBlockedError
          GET
        read the body, up to the size limit
      convert HTML, extract PDF text, or pass an image through
    fit the text to Pi's output limits, saving the rest
    ── all of the above bounded by withToolDeadline → ToolDeadlineExceededError
  Exit → resolve with the result, or throw new Error(failure.message)
```

## Rules the code follows

**Parse at the boundary.** Tool arguments, provider responses, environment variables, and
Pi result details all cross a `Schema`. Inner modules receive `PublicHttpUrl`, `SearchQuery`,
`SearchResult`, and `Option`s, never raw records. `Schema` parse errors never echo the rejected
value, which may be a credential.

**Tool parameters come from `Schema`.** `toolParametersJsonSchema` derives the JSON Schema Pi
advertises from the same struct that decodes the arguments; there is no second definition.

**Failures are values with a message for the model.** Every error class has `operation`, a
literal `reason`, and a `message` that says what failed, why, and what to do next. The message
is built where the failure is known, by one constructor function per error class
(`searchProviderFailed`, `requestFailed`, `blocked`). `piToolRunner` is the only place a failure
becomes a thrown `Error`, and it throws exactly that message.

**Cancellation is interruption.** Pi's `AbortSignal` interrupts the fiber. Interrupting a
request aborts its connection, and scopes release everything else. A timeout is the same
interruption followed by a typed `ToolDeadlineExceededError`. No code inspects a signal.

**The SSRF check runs on every hop.** `PublicWebClient` puts the guard under `followRedirects`
with `HttpClient.transform`, so a redirect to a private address is refused before it is
requested. The `fetch` client is told `redirect: "manual"` for exactly this reason.

**Third parties see nothing of this process.** `withPrivateHttpTelemetry` wraps every outbound
request: no trace headers leave, and no query string values enter spans.

## Known limits

- The address guard resolves a host name, and `fetch` resolves it again when it connects. A DNS
  server that answers the two lookups differently (DNS rebinding) is not detected.
- A host name DNS cannot resolve is allowed through, so that the request reports the failure.

## Testing

Tests run the production services over replaced edges, not mocks of the services themselves:

- `test/support/fake-web.ts` replaces `fetch` under the real `FetchHttpClient`, and
  `Dns.layerStatic` replaces the resolver. Redirects, streaming, aborts, and header handling run
  production code.
- `test/support/test-layers.ts` assembles those into ready layers for each service and tool.
- `TestClock` drives timeouts and cooldowns; no test sleeps.
- `test/fetch/public-web-client.socket.test.ts` uses real sockets for what a fake `fetch` cannot
  show: that redirects are not followed by `fetch` itself, that an oversized download stops, and
  that interruption closes the connection.
- Property tests (`it.prop`, `it.effect.prop`) state rules for all inputs: credentials never
  appear in output, the address guard never allows what its predecessor blocked, bodies are
  returned byte for byte, and `WebSearcher` matches a reference model of failover and cooldowns
  over arbitrary sequences of provider answers.

A failing property prints its shrunk input and a replay token.
