# Pi Web Tools

A [Pi](https://pi.dev) package that adds tools for fetching and searching the public web.

- `webfetch` fetches one public URL as Markdown, text, raw HTML, or an inline raster image.
- `websearch` searches the public web through an Exa or Parallel MCP-compatible endpoint.

## Install

Configure an Exa MCP-compatible endpoint, then install globally from GitHub:

```bash
export PI_WEB_TOOLS_EXA_ENDPOINT="https://your-exa-endpoint.example/mcp"
pi install git:github.com/dmmulroy/pi-web-tools
```

Or select Parallel:

```bash
export PI_WEB_TOOLS_SEARCH_PROVIDER="parallel"
export PI_WEB_TOOLS_PARALLEL_ENDPOINT="https://your-parallel-endpoint.example/mcp"
```

Try it for one Pi invocation without installing:

```bash
pi -e git:github.com/dmmulroy/pi-web-tools
```

Pi packages execute with your full system permissions. Review package source before installation.

## Tools

### `webfetch`

Parameters:

- `url` — required HTTP or HTTPS URL
- `format` — optional: `markdown`, `text`, or `html`
- `timeout` — optional timeout in seconds, clamped to `1..120`

Defaults and behavior:

- returns Markdown by default
- blocks private and local hosts and IP addresses, at the first URL and at every redirect
- follows at most five redirects
- rejects URL credentials and unsupported binary content
- extracts PDF text, one marked section per page, including PDFs served as `application/octet-stream`
- returns PNG, JPEG, GIF, and WebP images inline
- limits responses to 5 MB
- retries Cloudflare challenge responses with a browser-like fallback user agent
- adds guidance to 404, 401/403, and 429 errors, for example telling the model to use websearch instead of guessing GitHub raw URLs

### `websearch`

Parameters:

- `query` — required search query
- `maxResults` — optional result count, clamped to `1..20`
- `depth` — optional: `auto`, `fast`, or `deep`; `deep` is accepted as a compatibility alias for `fast`

Defaults and behavior:

- returns up to eight results
- defaults to Exa and optionally supports Parallel
- limits provider responses to 1 MB
- fails immediately, with how long to wait, while every configured provider is rate limited
- saves the raw provider response to a temporary file when it can't be parsed
- truncates large tool output and saves the complete output to a temporary file

## Configuration

`websearch` defaults to Exa and requires `PI_WEB_TOOLS_EXA_ENDPOINT` to contain a public HTTP or HTTPS URL for an Exa MCP-compatible endpoint:

```bash
export PI_WEB_TOOLS_EXA_ENDPOINT="https://your-exa-endpoint.example/mcp"
```

To use Parallel instead:

```bash
export PI_WEB_TOOLS_SEARCH_PROVIDER="parallel"
export PI_WEB_TOOLS_PARALLEL_ENDPOINT="https://your-parallel-endpoint.example/mcp"
```

Anonymous free-tier endpoints are rate limited heavily. Set an API key to raise the limits; it is sent as `Authorization: Bearer` and is never shown in output:

```bash
export PI_WEB_TOOLS_EXA_API_KEY="..."        # https://dashboard.exa.ai/api-keys
export PI_WEB_TOOLS_PARALLEL_API_KEY="..."   # https://platform.parallel.ai
```

If endpoints for both providers are set, the one selected by `PI_WEB_TOOLS_SEARCH_PROVIDER` (Exa by default) is primary and the other is a fallback. When a provider returns HTTP 429, searches switch to the other provider for the `Retry-After` duration (60 seconds by default, at most 10 minutes), then return to the primary. Searches also fail over when a provider's response can't be parsed (without a cooldown). Other errors do not trigger failover.

`PI_WEB_TOOLS_SEARCH_PROVIDER` must be `exa` or `parallel`; any other value is a configuration error rather than a silent fallback to Exa. Configuration is read when `websearch` is first called, so restart Pi after changing it.

`webfetch` does not require these variables. Per-call arguments can override `webfetch.format`, `webfetch.timeout`, `websearch.maxResults`, and `websearch.depth`.

## Development

Requires Node.js 22.19 or newer.

```bash
npm install
npm run check                                   # type check, then tests
npm run trace -- webfetch https://example.com   # run one real call and print its trace
npm run trace -- websearch "effect typescript"
```

The code is written with [Effect](https://effect.website). [`docs/architecture.md`](./docs/architecture.md) describes the services and the rules the code follows.

### Tracing

Every tool call is one trace: each service method and each HTTP request is a span. To watch a real Pi session, start the bundled collector and point Pi at it:

```bash
npm run trace:collect
PI_WEB_TOOLS_OTLP_ENDPOINT=http://127.0.0.1:4318 pi -e .
```

Any OTLP/HTTP collector works. Tracing is off when the variable is unset. Query string values, search queries, and API keys are never recorded. See [`docs/debugging-with-traces.md`](./docs/debugging-with-traces.md).

## License

[MIT](./LICENSE)
