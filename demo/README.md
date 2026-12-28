# Project Brain hosted demo runtime

See [architecture](../docs/architecture.md), [operations](../docs/operations.md), and [configuration](../docs/configuration.md). Use fresh isolated stores and explicit configuration. Runtime source is taken from the verified standalone application; private deployment files, existing databases and credentials are not included.

This permanent `demo` branch is separately published; never use it as the default local installation. With reviewed private configuration and prepared data, hosted operators use explicit `npm run start:demo` (identical to the existing systemd command `node demo/index.js serve`) or the separate `npm run index:demo`. No bare npm start/index launches a hosted process. Source staging via `npm run publish:demo` is not activation. For private project installation use `main`.

The hosted embedding launcher is explicit: `npm run embedding:demo` is equivalent to the existing direct supervised command `node demo/bge-worker.mjs` and accepts legacy deployment configuration aliases. The neutral `npm run embedding` command is kept for isolated local tests and uses only canonical owner inputs. Neither command installs model artifacts or starts Chroma.

### Fixed hosted chat source

The authenticated hosted chat displays one disabled Project / source ComboBox for the approved public AI Agent Fabric repository. It shows the full currently published ready index commit only when the current session has valid Fabric source-policy proof, otherwise the revision is unavailable. This is read-only metadata, not a branch claim, selector, source-discovery API or new access grant. Both guest and administrator chat remain bound to the same hosted source. The standalone password-owner multi-source selector and OTP primary-only behavior are unchanged.

### Weekly manual scan history

Researcher Stats includes a Monday UTC week selector. The administrator
can inspect the recorded manual pinned-scan counts and export the aggregate
JSON; invited demo viewers see only counts for their currently authorized
public Git revision. The counts reflect persisted scan starting events
and their current recorded outcomes. Missing history storage is reported
as not collected; zero means no matching recorded cycles. This does not
schedule scans, invoke the AI Researcher, estimate its quality, or expose
other sources, private paths, account details or internal cycle identifiers.

### Optional second approved public repository

Disabled unless the operator explicitly sets `DEMO_SECONDARY_SOURCE_ENABLED=true`, `DEMO_SECONDARY_SOURCE_DIR` (owner-only direct child of private DATA_DIR), `DEMO_SECONDARY_SOURCE_REF` (exact reviewed pinned public main revision), and `DEMO_SECONDARY_SOURCE_PROOF_SHA256` (exact separately reviewed source-proof.json hash). The staged knowledge.sqlite must be closed, checksum verified, contain the exact approved source manifest and complete graph/FTS snapshot; the dedicated immutable Chroma collection must pass actual strict BGE artifact identity and vector snapshot proof verification. The service opens the staged DB read-only and creates separate owner-only per-ref chat history under DATA_DIR. Existing primary Fabric DB/history/vector and quota ledger are unchanged. When Chat AI is enabled, `DEMO_AI_POLICY_ACK=public-fabric-and-project-brain-only` explicitly authorizes the two public repos; an unavailable second source falls back only to the existing Fabric service, never a different source for a selected request. No background indexing/model dispatch or public endpoint change is triggered.

### Fixed hosted Project Brain + AI Agent Fabric group (retrieval only)

The fixed group is an optional hosted demonstration, not a guest-created project group and not a replacement for standalone project groups. It is disabled by default. An operator may enable the retrieval-only backend with `DEMO_PROJECT_GROUP_ENABLED=true` **only** after the approved secondary publication is verified and the hosted group UI and integration have passed review. Existing source availability policy remains authoritative: both individual repositories must be currently authorized, and the exact current pins must remain valid for every operation. Project Brain is the logical main repository; AI Agent Fabric is the related public example. No package dependency or runtime relationship is inferred.

The backend extension is `POST /auth/demo/groups/{available,open,list,create,get,rename,pin,delete,chat,page,archive/list,archive/delete}`. It requires the existing authenticated cookie, CSRF and same-origin checks; browser-supplied source-selection headers are rejected. `available` returns one fixed group only when both sources are authorized. Open returns a current, user-bound proof and stable snapshot digest. Query and page requests require that current proof; exact repository UUID, slug, revision and canonical indexed path determine the actual adapter. Each retrieval reserves two operations atomically from the existing hosted retrieval admission budget (no additional quota), and shares the existing single search/page gate across both repositories. The bounded combined evidence response contains at most eight citations, 16 KiB excerpts, and only verified in-repository graph edges. Declared package dependencies are **not inspected** in this hosted group. No provider call, automatic rescan, model selection, scheduler or external access grant is introduced.

Group Chat history uses distinct owner/snapshot-bound tables in the existing private hosted chat database, never the knowledge indexes or individual-source history tables. Reopening an identical authorized snapshot preserves its chats; changed pins never redirect old citations. The archive shows minimal owner-only metadata for retained snapshots even when their old sources are no longer authorized, provided the explicitly enabled hosted catalog is loaded and permits explicit deletion. Include the original private chat database in the existing backup procedure; no new state service is required. The existing Project / source selector exposes the group only when both independently authorized repository entries match its exact snapshot. Selecting it changes the conversation scope, not the source permissions; group retrieval never uses the individual-source AI preference. Dashboard, Researcher and Stats show the selected group separately from per-repository status. A changed or unavailable saved snapshot requires explicit reselection; no automatic primary fallback. The operator must still explicitly enable the feature after the browser workflow and deployment prerequisites are reviewed.
