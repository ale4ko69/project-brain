# Reviewed public Project Brain runtime source extension

The generic approved Git loader still excludes all `runtime/` directories. An explicit trusted operator/deployment call may pass `{reviewedRuntime: true}` to `loadApprovedGitSource` only for the exact public Project Brain source:

- Stable source slug: `project-brain`
- Credential-free origin: `https://github.com/ale4ko69/project-brain.git`
- Full reviewed commit: `e6c3011ee4e6b769d3a705350a99e98cc509b88f`

The checked-in reviewed manifest records 17 specific direct regular tracked source/documentation blobs and their exact Git object IDs, SHA-256 and byte lengths. The loader verifies the manifest's immutable SHA-256 and exact source identity, each blob and the existing UTF-8 and credential filters, the normal source caps, and the combined manifest, count and total bytes. No directory wildcard, user-supplied manifest, mutable branch, runtime state, hidden files, database, environment, executable mode, symlink, vendor metadata, or default-policy override is supported. A mismatch fails closed; an updated source revision needs a separate review and manifest, never an inferred exception. Do not map this option to HTTP/browser input.

The reviewed public snapshot contains 202 approved files and 26 excluded files (2,100,565 included UTF-8 bytes). Combined source manifest SHA-256: `6498f5da41603575053107104f7fa357d1ab86e51916e4feda1e06b95736571c`. The body/headered BGE chunk counts are 2203/2235, within the existing 2600 limit. The disposable FTS/CodeGraph staging test does not establish live vector readiness.

Run `node --test tests/reviewed-public-runtime.test.js tests/approved-git-source.test.js` for synthetic exact-blob and denial tests. The separate reviewed snapshot is MIT-licensed public source; static content checks are additional safeguards, not a comprehensive DLP or provenance guarantee. The public auth implementation and vendor manifest remain excluded from this exception.
