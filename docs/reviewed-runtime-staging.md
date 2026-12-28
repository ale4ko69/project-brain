# Reviewed public Project Brain runtime source extension

The generic approved Git loader still excludes all `runtime/` directories. An explicit trusted operator/deployment call may pass `{reviewedRuntime: true}` to `loadApprovedGitSource` only for the exact public Project Brain source:

- Stable source slug: `project-brain`
- Credential-free origin: `https://github.com/ale4ko69/project-brain.git`
- Full reviewed commit: `e6c3011ee4e6b769d3a705350a99e98cc509b88f`

The checked-in reviewed manifest records 17 specific direct regular tracked source/documentation blobs and their exact Git object IDs, SHA-256 and byte lengths. The loader verifies the manifest's immutable SHA-256 and exact source identity, each blob and the existing UTF-8 and credential filters, the normal source caps, and the combined manifest, count and total bytes. No directory wildcard, user-supplied manifest, mutable branch, runtime state, hidden files, database, environment, executable mode, symlink, vendor metadata, or default-policy override is supported. A mismatch fails closed; an updated source revision needs a separate review and manifest, never an inferred exception. Do not map this option to HTTP/browser input.

The reviewed public snapshot contains 202 approved files and 26 excluded files (2,100,565 included UTF-8 bytes). Combined source manifest SHA-256: `6498f5da41603575053107104f7fa357d1ab86e51916e4feda1e06b95736571c`. The body/headered BGE chunk counts are 2203/2235, within the existing 2600 limit. The disposable FTS/CodeGraph staging test does not establish live vector readiness.

Run `node --test tests/reviewed-public-runtime.test.js tests/approved-git-source.test.js` for synthetic exact-blob and denial tests. The separate reviewed snapshot is MIT-licensed public source; static content checks are additional safeguards, not a comprehensive DLP or provenance guarantee. The public auth implementation and vendor manifest remain excluded from this exception.

## Operator-only immutable semantic staging

Use the reviewed loader in the separate staging CLI. From the reviewed release
checkout, with the public source already cloned and checked out at the exact
approved revision, a private owner-only canonical staging parent, and separately
configured loopback strict BGE and Chroma services:

```sh
node tools/stage-public-project-brain.js /absolute/approved-source \
  /absolute/private-parent/new-project-brain-stage \
  http://127.0.0.1:8000/ http://127.0.0.1:8093/
```

The output directory must not already exist. The command reads only the exact
reviewed Git objects (202 files, 2203 body chunks); it never fetches Git. It
uses existing strict BGE sequential batches (at most four texts), a fresh
random immutable Chroma namespace, and a separate SQLite database, not the
active source or its history. No paid LLM is used. The private directory and
files are owner-only. The command publishes `source-proof.json` only after
the exact SQLite manifest/storage digest, integrity check, and full semantic
row/collection verification succeed. It prints the pinned proof SHA256, not
source content or endpoint credentials. The output contains
`knowledge.sqlite` and `source-proof.json`; chat history is separate and not
copied from another source.

This is staging, not activation. The hosted operator must separately verify
and pin the proof and source in deployment configuration. A failure leaves
partial private artifacts and any incomplete/orphan collection for operator
review, never automatically deletes or overwrites a collection. Do not reuse
a staging directory, and do not point this command at an active source.
A new reviewed commit needs a new reviewed source manifest. Local model and
Chroma service provisioning, resource limits, and deployment are separate.
