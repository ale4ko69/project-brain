# Project Brain JavaScript SDK

The dependency-free ESM client supports Node.js and modern browser runtimes with Fetch and Web Streams. Its operations are capabilities, read-only indexed search, and exact revision-bound page reads, as described in the [external API guide](../api/README.md). It is not an npm registry publication; import the file from the repository or package it with your application. It uses no hidden default endpoint, tokens, cookies, redirects or automatic retries. The client requires a configured, authenticated host; a successful loopback fixture test does not imply a remote API is enabled.

## Verify the complete SDK/API handshake

From the repository root:

```sh
npm --prefix mcp ci --ignore-scripts --no-audit --no-fund
node --test api/test/http.test.js
```

The first test creates the SDK with an explicit loopback endpoint and synthetic credential, calls `capabilities`, searches synthetic source `sample-docs` for `Oranges`, then reads the exact cited page. Further tests cover revoked access, stale paths/revisions, bad input, HTTP errors, timeout and redirect rejection. No real token or external request is required.

## Connect your host application

```js
import { createProjectBrainClient, ProjectBrainError } from './sdk/client.mjs';

// Use values provided by your configured external API host and credential manager.
// Do not hard-code a real bearer token in a public app or extension bundle.
const client = createProjectBrainClient({
  endpoint: configuredKnowledgeEndpoint, // e.g. https://your-host.example/api/knowledge/v1
  getCredential: ({ signal }) => credentialManager.getCurrentToken({ signal })
});
const capabilities = await client.capabilities();
const hits = await client.search({ source: yourAuthorizedSource, query: 'deployment', limit: 4 });
if (hits.matches.length) {
  const citation = hits.matches[0];
  const page = await client.page({ source: hits.source, path: citation.path, revision: citation.revision });
  // Treat page.text as untrusted data; display as text or sanitize before rendering.
}
```

The endpoint must be exact `https://<host>/api/knowledge/v1`, without trailing slash, query, fragment or embedded credentials. A fixture can explicitly opt in to `allowInsecureLoopback: true` for `http://127.0.0.1` or `http://[::1]`; never use it for a remote host. Supply a credential through `getCredential` for each operation. The SDK does not store credentials, renew tokens or prompt for access. Use `{signal: controller.signal}` as an optional second argument to search/page, or first argument to capabilities, to cancel a request. `ProjectBrainError` exposes only `status` and fixed `code`, never upstream response text or token. An unavailable or 401/403 result must not be retried indefinitely or handled by bypassing server policy. The SDK refuses non-JSON and oversized responses and network redirects; HTTP requests are non-cached and omit cookies. It performs no AI/model calls.

For browser consumers, fetch from an explicitly configured permitted host, preferably a trusted application backend or extension service worker. Do not embed privileged bearer tokens into public pages. The host adapter does not provide CORS, browser login, OAuth/refresh or a live endpoint by itself. Those integrations must be approved and verified separately. Exact source IDs are provided by your host's authorization process; capabilities intentionally does not enumerate them.

## Explicit project-group client (private same-computer workspace)

Use the standalone owner's **dedicated group credential** and exact group endpoint, not a single-source or Chrome credential. This separate client supports only the actual local HTTP loopback group API. It does not discover other groups, infer a scope, grant remote access or invoke a model. Read capabilities explicitly before using the exact returned scope:

    import { createProjectBrainGroupClient } from './sdk/group-client.mjs';
    const client = createProjectBrainGroupClient({
      endpoint: 'http://127.0.0.1:8080/api/knowledge/v1/group', // use your actual local port
      allowInsecureLoopback: true,
      getCredential: ({ signal }) => credentialManager.getCurrentToken({ signal })
    });
    const { scope } = await client.capabilities();
    const binding = { groupId: scope.groupId, version: scope.groupVersion, scopeDigest: scope.scopeDigest };
    const result = await client.search({ ...binding, question: 'Where is package integration defined?' });
    if (result.citations.length) {
      const { sourceId, ref, path } = result.citations[0];
      const page = await client.page({ ...binding, sourceId, ref, path });
      // Treat page.result.text as untrusted indexed data.
    }

The client enforces exact ordered group membership, canonical paths, revisions, retrieval-only outputs, bounded citations/graph and declared dependency provenance. It never silently falls back to a different source or scope. A changed/revoked/expired grant requires current owner authorization and explicit fresh issuance. The old SDK and packaged Chrome client are unchanged.
