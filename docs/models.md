# Model configuration

Chat and Researcher are independent workload roles with independent identity assignments, enabled state, provider/model configuration, usage ledger, and quotas. A deployment can explicitly select the same authorized credential for both roles without sharing their usage accounting. The current demonstration uses one direct OpenAI-compatible adapter, with the OpenAI provider as configured service. Model selection is limited to administrator-approved choices. No automatic provider fallback or second billable call for related questions is required.

The adapter bounds request size, output tokens, concurrency and budgets; model calls require a valid current authorization and source. Unavailable provider or exhausted quota can lead to an explicitly labeled evidence-only result, never a silent paid fallback. Personal provider connections and additional adapters/CLI sessions are future capabilities; they are not enabled in the current demonstration.

## Independent self-hosted workload settings foundation

The local configuration layer starts with both Chat and Researcher disabled.
Retrieval and deterministic indexing must remain independent of any model
configuration. A trusted, authenticated local owner can call
`createLocalWorkloadSettings(db, {getAdminSubject, env, credentialDirectory})`,
then `inspect(identity)` or `configure(identity, {role, version, settings})`.
The caller must supply a private runtime SQLite database and verified owner
identity; this module is not a browser route or an installer. Each workload
has an independent versioned record. A stale version or invalid new settings
is refused before replacing the previous record. A disabled workload cannot
prepare an AI provider; use `{enabled:false}` to disable it.

Example of a single workload record (illustrative, do not use a real secret
in the object):

```json
{
  "enabled": true,
  "provider": "openai-compatible",
  "model": "your-approved-model",
  "endpoint": "https://your-provider.example.invalid/v1/chat/completions",
  "allowHttpLoopback": false,
  "credential": "environment",
  "timeoutMs": 45000,
  "budget": {
    "perDeployment": 20,
    "perPrincipal": 10,
    "maxInputTokens": 24000,
    "maxOutputTokens": 512,
    "maxDailyTokens": 100000
  }
}
```

Supported providers in this slice are official OpenAI (fixed HTTPS
api.openai.com/v1/chat/completions) and a compatible Chat Completions endpoint
that accepts bearer authorization and the grounded JSON response contract.
No claim of arbitrary provider, CLI, OAuth, native Responses, embedding or
model-discovery support. Explicit operator approval is required for any
endpoint that receives authorized source material. No automatic fallback,
routing, redirects or outbound connectivity probes occur. Plain HTTP is
rejected except exact 127.0.0.1 loopback with explicit allowHttpLoopback;
never expose that service through an untrusted proxy. Use verified HTTPS
otherwise. Timeout is bounded to 1–120 seconds (existing demo default 45s).

Credential mode environment uses the exact workload variable CHAT_AI_API_KEY
or RESEARCHER_AI_API_KEY; legacy aliases and the other role are never used.
Alternatively private-file resolves chat.credential or researcher.credential
only in the explicit, canonical POSIX owner-only directory. Files must be
regular, owner-only and neither symlinks nor hard links. A trailing newline is
allowed; the credential must be a nonempty bounded bearer token. Windows ACL
support and provider-secret creation/rotation UI are not implemented here.
No raw credential is stored in the settings database or returned from
inspect/configure, and invalid/missing credential changes do not replace
working settings. A removed credential produces unavailable status, never
borrowing a key. An administrator may deliberately configure the same
authorized value in two separate variables/files, but the accounting remains
independent.

The internal prepare(role) returns a role-bound callable, opaque role-specific
credential reference and immutable workload limits for the existing
createWorkloadLedger. The caller must reserve quota via that ledger, provide
current source/identity authorization before dispatch, finalize usage, and
rebuild limits after configuration changes. The callable checks the exact
runner/provider/model/credential reference, reservation bounds, current config
version and authorization, rejects secret echoes and redacts transport errors.
Local Chat optionally releases complete citation-validated sections from real
official OpenAI SSE; compatible providers and Researcher remain complete-only.
Local HTTP NDJSON clients receive real processing stages, and history stores
only a final validated answer after authorization and source/config rechecks. Configuration does not
test model availability, credentials, pricing or billing by making a paid
request. Budget caps bound requests/tokens, not a monetary guarantee.

Existing hosted demo configuration and adapter remain separate. This tested
foundation uses injected transport and an actual local ledger with synthetic
data, not live model requests. The standalone startup/settings UI, authorized
paid execution wiring and independent Researcher scheduling still need to
adopt this contract; neither model configuration nor a working model endpoint
is required for owner authentication.
