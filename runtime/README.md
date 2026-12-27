# Shared HTTP runtime

`http-handler.js` is the common request handler for private standalone and
hosted demonstration profiles. It receives an explicit local or hosted profile, approved source slug and profile-specific retrieval admission, plus knowledge, chat, identity,
history and optional policy/service adapters from the selected entrypoint. It
does not configure or start hosted services, open deployment databases or
perform indexing. Local startup imports this module directly; the existing
hosted entrypoint wraps the common handler with its pinned source and admission adapter for backward compatibility. The local entrypoint supplies no hosted retrieval admission cap; configured AI workload limits and the common request concurrency/cancellation safeguards still apply.

The current route map and historical browser assets under `demo/` and
`ui/assets/` are retained without modification. Only fixed route mappings
and the pinned Shoelace asset inventory resolve those paths. This extraction
does not yet split the hosted authorization routes and UI policy; future
migration must preserve local/hosted authorization behavior and database
compatibility. Both release allowlists must include `runtime/http-handler.js`
when packaging a revision containing this extraction; its digest is part of
the staged release identity reported by About.

The hosted policy file `demo/retrieval-admission.js` is required only in a hosted runtime artifact and is also attested by the demo release identity. It does not load during standalone startup.


## Profile-specific release provenance and future source boundaries

The neutral `public-info.js` renders About, version and notices for both runtime
profiles. Callers select the expected release profile from their actual entrypoint,
not from untrusted request parameters or an arbitrary manifest. A production
artifact attests its standalone entrypoint, local owner sign-in and setup assets;
a demo artifact attests its hosted entrypoint, invitation login and admission
policy. Both attest the shared HTTP handler and chat template/controller. Missing,
cross-profile or tampered manifests show the package version without a verified
source revision. The old `demo/public-info.js` path is no longer required.

Keep moving shared retrieval, semantic, history, provider, auth transport and UI
modules into neutral locations incrementally without renaming persistent SQLite
tables. Profile-neutral modules may not consult hosted admission configuration
or use the hosted source as a fallback. Hosted-only startup, fixed-source policy,
invitation, notification and guest/admin admission remain an explicit demo-branch
overlay. For each main-to-demo source sync, inspect the merge tree and explicitly
retain the reviewed hosted-only paths that a plain merge might otherwise delete.
Keep the demo's explicit startup aliases and tests separate, and update the
source-artifact allowlists for every relocation before staging. No source merge
or staging command automatically activates a deployment.


The shared FTS query implementation (`fts.js`), structural search and incremental
parse cache (`graph-search.js`), and Python AST parser (`graph-symbols.py`) live
here. Both runtime profiles access them through the knowledge adapter. The Python
parser remains a sibling of graph search and is resolved relative to that module;
the original storage schema, limits, cache behavior and source authorization are
unchanged. Replace the three old demo paths with these runtime paths in hosted and
production artifact allowlists.


Conversation storage and safe transcript import, owner profiles and the bounded
grounded SSE parser are now under `runtime/history.js`, `runtime/chat-import.js`,
`runtime/profiles.js`, and `runtime/stream-protocol.js`. Both profiles use these
same implementations and preserve their existing SQLite tables, source-binding,
authorization, typed graph history validation and streaming protocol. No new
schema migration or hidden duplicate module is introduced. The history/profile
imports now use the sibling neutral provider and instruction-policy modules. Update each artifact's explicit allowlist by
replacing these four old demo paths with their neutral runtime paths.


The shared AI provider adapter and instruction validator now live in
`runtime/ai-provider.js` and `runtime/instructions-policy.js`. They retain the
validated streaming protocol, typed graph evidence constraints, token accounting
and instruction limits for both runtime profiles, with the same explicit
provider endpoint validation. Hosted-specific provider settings, admission,
workload policy and fixed-source orchestration remain separate. Replace the two
historical demo paths in explicit release allowlists; there is no duplicate copy.


The shared knowledge coordinator, semantic embedding client and vector adapter
now live in `runtime/knowledge.js`, `runtime/semantic.js` and
`runtime/vector.js`. The coordinator uses sibling FTS/graph modules and the same
shared manifest, checkpoint and source-access policy; the vector adapter uses the
same sibling semantic and knowledge helpers. Both profiles retain their existing
SQLite, Chroma and BGE contracts, incremental index behavior and source
authorization. BGE inference also lives in the neutral runtime; see the worker profile
contract below. Replace these
three historical demo paths in each release allowlist.

## Independent embedding service

`runtime/bge-worker.mjs` is the shared offline BGE inference implementation.
The standalone `npm run embedding` launcher reads only the explicit canonical
`EMBEDDING_MODEL_DIR` and `PB_LOCAL_BGE_ARTIFACT_IDENTITY` environment inputs.
The hosted wrapper `demo/bge-worker.mjs` retains the existing supervised command
and normalizes legacy deployment environment aliases before calling the same
worker. No model or listener is started by importing the neutral module.
Inference uses the preacquired canonical local model only, listens at
127.0.0.1:8092, and does not install, fetch or start Chroma. Chroma is a separately
provisioned loopback vector-store service (illustrative port 8000), not the
embedding worker. Local semantic retrieval requires the artifact identity flag.
Include the neutral worker in the release source allowlist, plus the hosted
wrapper and legacy config adapter only for hosted startup. These tests use
synthetic files and a fake transformer; actual model installation/inference
and private service validation remain separate.

## Shared authentication transport and component asset inventory

`auth-http.js` and `shoelace-assets.json` are the shared HTTP authentication
transport and fixed component asset allowlist for both profiles. They retain
the exact former implementations and filenames under this neutral directory,
including profile-specific cookie, CSRF, local-origin and hosted admission
checks. Standalone startup no longer imports any JavaScript or JSON module
from the historical demo directory. Its shared browser templates still use
fixed historical asset paths; relocation does not yet remove those assets or
split hosted-only routes from the common transport. Replace the two former
demo paths in both explicit release allowlists without retaining duplicates.

## Shared shell assets

The pinned browser routes for `/preview-assets/shell.css`,
`/preview-assets/auth.css` and `/preview-assets/components.js` now resolve
their byte-identical shared files under `ui/assets/`. Both profiles retain
the original URLs, media types, CSP and route restrictions. The Chrome
extension build consumes the same shell stylesheet; its packaged file
name and bytes are unchanged. Include the new three paths in explicit
release allowlists instead of the old demo paths. The shared Chat
template/controller and hosted-only browser pages have not moved yet.

## Hosted static asset boundary

The hosted entrypoint explicitly supplies its fixed static asset resolver
from `demo/browser-assets.js`. It owns the token-preview HTML and preview,
hosted login, admin and guest-observability scripts; their existing URLs,
CSP and media types are unchanged. The common handler resolves shared
assets first, and authenticated page handling still takes precedence over
the token-preview fallback. Local startup neither imports nor accepts a
hosted resolver. The preview stylesheet remains shared because local Chat
and Dashboard use it. Include the new resolver in the hosted artifact
allowlist only. Hosted authenticated page rendering and authorization route
extension are separate later steps.

## Hosted page boundary

`demo/browser-pages.js` owns hosted page selection, including authenticated
login/chat, guest/administrator views, the guarded original-login visual
preview and the unauthenticated token-only root. It is injected by the
hosted entrypoint and cannot be supplied to a private local workspace.
Common response headers, authentication resume, profile-specific access
and original status/redirect precedence remain unchanged. The local
handler retains its own login/setup and shared Chat rendering, with
existing owner checks and denial of unsupported hosted pages. No hosted
page renderer loads at standalone startup. Include its source path in
the hosted release allowlist only. Authentication-route extraction is a
separate step.

## Hosted admission HTTP extension

Hosted invitations, notification/access requests and guest observability
are implemented in the explicit `demo/admission-http.js` extension. The
hosted entrypoint injects it with the exact approved source slug. The
shared auth transport still owns request method, bounded JSON, cookies,
CSRF, identity revalidation and generic responses; no hosted route can
bypass those checks through the extension. Anonymous access request
responses retain their uniform privacy-preserving error behavior.
Local-owner transport does not accept the hosted adapter and rejects
unknown auth routes after checking local-origin authority. Hosted
administrator routes, shared chat/profile authorization and OTP
compatibility remain unchanged pending separate review. Include the new
extension only in the hosted artifact allowlist.

## Hosted administrator HTTP extension

`demo/admin-http.js` owns the fixed administrator routes for dashboard,
sources, source policy, teams, models and scanner control. The hosted
entrypoint composes the administrator and admission route adapters. Both
use the same authentication transport, including bounded JSON, cookie
and CSRF enforcement, exact verified administrator role and fresh
identity rechecks before mutations and before returning results. Local
owner routes do not load either extension and unsupported administrator
URLs remain inaccessible. No shared history, profile, local settings or
provider selection logic has changed. Include this extension only in the
hosted release allowlist.

## Neutral shared Chat UI

The shared Chat template `ui/ui-chat.html`, controller
`ui/assets/ui-chat.js`, and preview stylesheet `ui/assets/ui-preview.css`
are relocated byte-for-byte. Shared asset resolution is now project-rooted
and no longer requires the historical demo directory. Browser URLs,
existing Shoelace components, selected-source controls and hosted single
source behavior remain unchanged. The hosted renderer loads the same
neutral Chat template after its existing authorization checks. About's
shared attestation requires the new exact template/controller paths;
the old paths are not accepted or retained. Replace all three source
paths in both profile release allowlists.

## Explicit history authorization source

The shared auth transport receives the approved source slug from its
actual entrypoint when a source policy is supplied. It uses that exact
scope for transcript import and history replay proofs before and after
authentication revalidation, never a default public project. The hosted
entrypoint retains its fixed approved public slug; local history authority
and persisted history schema are unchanged.

The shared history store now also requires an explicit canonical source
slug. An existing source-bound database must retain that exact binding.
Historically unbound single-source databases are rejected unless the
trusted deployment entrypoint supplies its exact matching legacy scope
(without a local relation revision). The hosted entrypoint supplies its
original fixed scope explicitly; standalone does not claim unbound
legacy databases. Existing local history migrations and table names
remain unchanged.

## Standalone source distribution

The default branch retains only shared and standalone code. Hosted
deployment wrappers, fixed-source admission policy, pages, authorization
and configuration examples are kept on the permanent demo branch. Some
neutral interfaces accept the separately supplied hosted adapters; they
do not load or supply hosted configuration. Legacy SQLite table names are
kept for compatible data migration, not as dependency paths. Shared test
cases run on both branches; hosted-only cases and fixtures remain on demo.
