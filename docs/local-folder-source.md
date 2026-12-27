# Approved local documentation-folder source

This component is a read-only loader for a specifically approved local folder, independent of the Git commit loader, source registry, database and UI. It supports ordinary Markdown/text and selected UTF-8 code/config/documentation formats under the existing shared source file policy. It does not execute files, follow links, use a model, fetch remote material or modify the folder. It produces a complete in-memory candidate; the loader itself does **not** publish an index. A private standalone workspace now supports one explicitly approved folder via `npm run setup:folder`; see [local setup](../standalone/README.md#alternative-one-local-documentation-folder-source-linux). The setup pins the initial revision and binding and refuses unapproved changed content at restart. The explicit offline `npm run repin:folder -- <private-config>` operation is implemented for vector-disabled folder workspaces with journal recovery; a private staged registry and explicit isolated candidate FTS/CodeGraph indexing (and configured local Chroma mode proofs) are available for non-serving candidates, while multi-source runtime routing, vector-mode repinning and live refresh remain separate work. See [staged source registry](../standalone/README.md#staged-private-source-registry).

## Trusted registry/operator contract

The caller is responsible for verifying owner/operator approval for the exact local directory. Never build this descriptor from an unverified chat, MCP, browser, API or agent path, or infer approval from a folder name. Use a distinct stable unique source slug allocated by the registry. A display label can default to the folder basename, but different folders with the same basename must retain independent source IDs, slugs, ACLs and citations.

```js
const { loadApprovedFolderSource } = require('./shared/approved-folder-source');
const descriptor = {
  approvedSource: true,
  slug: 'engineering-docs',
  sourceRoot: '/absolute/owner-approved/sources',
  folderDir: '/absolute/owner-approved/sources/engineering'
};
const candidate = await loadApprovedFolderSource(descriptor, {
  allowed: () => registryStillAuthorizesThisSource() // synchronous trusted check
});
// candidate.slug, candidate.ref, candidate.files, candidate.manifest,
// candidate.skipped, candidate.binding
```

The example paths and policy callback are illustrative, not actual machine paths or an authorization implementation. Both paths must already exist, be canonical absolute paths (no traversal, symlink, hidden or credential ancestor, or virtual/system root) and the exact folder must be inside the separately approved root. The folder can equal the approved root if it is a suitable specific folder; a filesystem root itself is not accepted. Keep source and runtime/index storage separate in the eventual workspace registry. Use explicit `approvedSource: true` only after trusted operator approval; the boolean alone is not authentication. No public HTTP route, arbitrary-path UI selector or registry mutation is part of this loader. The private installer and staged registry terminal commands are trusted operator callers; the latter register candidate metadata and can explicitly publish an isolated candidate index, optionally with an already configured verified local Chroma collection; registration itself does not publish, and indexed candidates remain non-serving.

The first successful scan returns an opaque registry-private inode/device `binding` for the approved root and folder. Persist it in the trusted registry alongside the descriptor, and pass `expectedBinding: candidate.binding` on future scans. A replaced/moved root or folder identity fails closed and requires explicit reapproval, not silent path rebinding. Binding metadata and absolute local paths must stay in protected configuration, not search citations or public status. The caller must also ensure unique slug/owner/ACL and reject duplicate or overlapping source approvals where inappropriate.

## Candidate and incremental reconciliation

- `files` has the same `{relativePath,content,hash}` contract as `loadApprovedGitSource`. Text is decoded UTF-8, file hashes are SHA-256 of captured raw bytes, and paths are source-relative slash-separated canonical paths.
- `manifest` is the sorted list `{relativePath,hash,bytes}` of included files only. `ref` is a deterministic 64-character SHA-256 over the domain-tagged canonical manifest, not a Git commit or timestamp. The same included path/bytes produce the same revision; edits, additions, deletions or renames change it. Two independent sources can share a revision hash but their unique slugs isolate their citations.
- Candidate and nested records are frozen. No partial candidate is returned on error, changed file metadata, directory change, disabled source, root binding mismatch or exceeded scan budget. The loader never writes a registry, index database, checkpoint, source file or previous descriptor. An excluded-only change does not change the indexed revision.
- The private offline repin command now compares the previous verified ready manifest to the complete candidate by exact path and hash (unchanged/add/edit/delete; rename is delete/add unless an unambiguous same-hash pairing is needed for display). It previews the diff, requests exact candidate approval, rechecks current owner/source/config and commits under the existing atomic index/checkpoint contract plus durable config journal. It preserves the previous ready revision on loader/index failure and never turns an incomplete candidate into a published deletion list. See [offline repinning and recovery](../standalone/README.md#update-an-existing-approved-documentation-folder-offline). A future multi-source registry/live scanner must preserve the same boundary; never use a folder content hash to bypass authorization of a source.

Default limits: 1,000 included files, 128 KiB per file, 8 MiB included text, 16 MiB total candidate bytes read (including text later rejected), 10,000 directory entries and depth 24. Limits are bounded configuration options (`maxFiles`, `maxBytes`, `maxTotalBytes`, `maxScanBytes`, `maxEntries`, `maxDepth`); budgets fail closed instead of truncating a complete manifest. Unsupported or oversized single files are excluded, and a folder with no eligible files is rejected. This bounded synchronous filesystem work should be run in the future background scanner worker, not the interactive HTTP request loop.

## Filesystem and privacy boundary

This implementation intentionally requires Linux descriptor-relative filesystem support (`/proc/self/fd`, `/proc/self/fdinfo`, `O_NOFOLLOW`, `O_DIRECTORY`). It opens every ancestor without following links; traverses only from opened directory descriptors; rejects external/nested mount traversal (including bind mounts via mount ID); skips symlinks, hardlinked files and other non-regular entries; and checks file identity/metadata before and after bounded reads and in a second verification pass. Directory names/order/metadata within the approved folder are verified, ambiguous case collisions are refused, and an observed mid-scan change prevents publication. Canonical ancestors outside the scanned folder are bound by identity/type rather than mutable directory timestamps, so unrelated sibling activity does not falsely reject a stable approved source; actual scanned descendants still require exact metadata consistency. It captures immutable file bytes, not a filesystem transaction; an edit after the final verification may require another scan. This is not a guarantee against an attacker who already controls the operator account or filesystem. Windows/macOS support needs an equivalent verified safe-open implementation; the loader fails closed rather than falling back to a racy path-based walk.

The shared source file allowlist excludes hidden paths, known dependency/build/runtime dirs, archives, binaries, unsupported formats and recognized secret patterns. The local-folder loader additionally excludes private/credential/backup/data directories, credential-like filenames, malformed/ambiguous paths, unsupported or oversize files and likely inline secrets such as literal password/token assignments, bearer tokens, JWTs and credentials embedded in URLs. These conservative filters can exclude legitimate examples; they are not comprehensive data-loss prevention. Approve only a non-confidential folder intended for indexing, inspect the candidate manifest, and enforce the same trusted source ACL on every later search/read. PDFs, Office documents, OCR and external attachment extraction are not supported by this text loader.

## Verify

From the checkout root on Linux:

```sh
node --test tests/approved-folder-source.test.js tests/approved-git-source.test.js
```

The folder tests create disposable synthetic sources only and verify same-name isolation, deterministic sorted revisions, edits/additions/deletions/renames, hidden/secret/private/binary/oversized-file exclusion, symlink/hardlink and root replacement refusal, concurrent directory changes, harmless ancestor sibling churn, strict scanned-directory race denial, and bounded failure with unchanged previous descriptors. The existing Git loader remains separate and unchanged. No actual private user folder, live runtime, external API, or provider is used.
