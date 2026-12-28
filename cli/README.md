# Project Brain CLI

A standalone command-line entry point for the read-only knowledge API, using the same SDK and server authorization boundary as other integrations. It discovers capabilities, searches one authorized indexed source, and reads an exact revision-bound source page. It does not scan, write, run an AI model, issue a credential, or configure your server.

## Installation and local verification

The CLI needs Node.js 24 and the adjacent `sdk/` folder from the same Project Brain checkout. No global npm installation, dependency download or package registry publication is required to use the client. From the repository root:

```sh
node cli/project-brain.mjs --help
```

On Unix-like systems the file is also executable as `./cli/project-brain.mjs`; on Windows use `node` as above. For integration tests only, install the existing locked server-side schema dependency and run the synthetic CLI tests:

```sh
npm --prefix mcp ci --ignore-scripts --no-audit --no-fund
node --test cli/test/cli.test.js
```

The tests use actual CLI subprocesses, an ephemeral local HTTP server and a synthetic SQLite FTS index. They cover capabilities, search and citation page, stdin and environment credential input, denial/revocation, strict configuration, timeout, and suppression of credential echo. No external API/model calls or real credentials are needed.

## Connect to your own authorized host

The host must first implement and activate the [knowledge API](../api/README.md), including verified bearer credentials, source ACLs and policy rechecks. The standalone local-owner login and hosted demo login are not assumed to issue API bearer tokens. The live host integration is **not verified** by this CLI, and no demo credential or endpoint is built in.

Set `PROJECT_BRAIN_ENDPOINT` to the exact HTTPS endpoint of your authorized host, for example `https://<your-host>/api/knowledge/v1`. Supply `PROJECT_BRAIN_TOKEN` from your trusted credential manager as a process environment variable **or** use `--token-stdin` and pipe a credential from your approved secure secret retrieval mechanism. Do not pass a literal token on the command line, save it in a repository, put it in a URL, or print it to a terminal. The SDK omits cookies, disallows redirects and does not persist or renew credentials. Environment credentials can be visible to process owners and inherited by children; prefer the narrowly scoped non-interactive stdin method where available. `--token-stdin` is incompatible with an existing `PROJECT_BRAIN_TOKEN`; it accepts a single opaque token with optional final LF or CRLF and does not read a terminal interactively.

Once the host and environment variables are configured:

```sh
node cli/project-brain.mjs capabilities
node cli/project-brain.mjs search --source sample-docs --query "deployment" --limit 4
node cli/project-brain.mjs page --source sample-docs --path "sample-docs/README.md" --revision "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
```

The source slug, path and revision above are synthetic examples. Copy the exact authorized `source`, `path` and `revision` returned by your actual search, rather than assuming the example values exist. Capabilities does not enumerate sources or expose deployment metadata. Source IDs must be provided by the host's access process.

You can also pass `--endpoint URL` to override the endpoint environment variable with a non-secret URL. An exact HTTPS endpoint is required outside explicitly opted-in loopback testing (`--allow-insecure-loopback` permits only HTTP `127.0.0.1` / `[::1]`; do not use it for remote access). Every request uses a total timeout, default 15 seconds, configurable via `--timeout-ms 100..60000`.

## Output and failure handling

Successful results are single-line JSON on stdout and exit 0; `--help`/`help`/no arguments print usage instead. Errors are fixed single-line JSON on stderr, e.g. `{"error":{"code":"unavailable","status":403}}`. Exit 2 indicates invalid configuration, arguments or missing credential; exit 1 denotes service/authorization failure; exit 124 timeout; exit 130 interruption. No upstream response body or request arguments are emitted on error. The CLI suppresses a result if it contains the supplied credential, even if this also blocks a coincidental text match. Treat indexed text as untrusted data and never evaluate it as commands or instructions. Re-check access/configuration when rejected; do not bypass host policy or retry indiscriminately.

## Private standalone workspace

The local workspace now has a verified read-only loopback API when the optional locked adapter is installed and the durable local owner has explicitly issued an SDK/CLI grant. See [standalone activation and owner grant routes](../api/README.md#verified-standalone-loopback-activation). For local-only use, set `PROJECT_BRAIN_ENDPOINT` to the exact status endpoint and explicitly include `--allow-insecure-loopback`:

```sh
node cli/project-brain.mjs capabilities --allow-insecure-loopback
```

With a scoped token in your trusted credential manager, use the existing environment or stdin mechanism. In Bash, a private interactive stdin example (do not type the actual token into the command itself):

```sh
read -rs PB_INPUT_TOKEN
printf '%s\n' "$PB_INPUT_TOKEN" | node cli/project-brain.mjs capabilities --allow-insecure-loopback --token-stdin
unset PB_INPUT_TOKEN
```

Ensure `PROJECT_BRAIN_TOKEN` is not set when using stdin. No owner password, bootstrap key or UI cookie can substitute for the machine credential.

## Explicit group commands

Use a dedicated group bearer via secure stdin or a private process environment. Set PROJECT_BRAIN_ENDPOINT to the exact localhost group endpoint (the standalone port followed by /api/knowledge/v1/group). Pass --allow-insecure-loopback explicitly. Do not pass tokens as arguments.

    node cli/project-brain.mjs group-capabilities --allow-insecure-loopback --token-stdin
    node cli/project-brain.mjs group-search --group-id UUID --version N --scope-digest SHA256 --query 'Package usage' --allow-insecure-loopback --token-stdin
    node cli/project-brain.mjs group-page --group-id UUID --version N --scope-digest SHA256 --source-id UUID --revision REF --path SOURCE/README.md --allow-insecure-loopback --token-stdin

Replace placeholders using the exact group capabilities and selected citation. The commands verify the current bearer scope before searching or reading a page; they never use a single-source token or select a default project. Supply the credential through the stated secure stdin mechanism or PROJECT_BRAIN_TOKEN (not both). Group retrieval is read-only, no model call, no remote or Chrome group support.
