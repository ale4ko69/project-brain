# Verified source-only browser vendor bootstrap

This standalone tool is intended for the source-only Project Brain checkout. It needs Node 24 (built-in fetch, crypto, and filesystem only). It does not use npm, install a runtime, execute downloaded code, or modify a running service. Place vendor-install.mjs and vendor-manifest.json together in a trusted tools directory. The manifest lists the exact 85 runtime assets (3,830,762 bytes): five version-pinned browser libraries and their original complete license files.

## Verify an existing checkout without networking or writes

    node vendor-install.mjs --root <absolute-existing-project-directory> --verify-only

JSON reports correct, missing and mismatched assets; exit 2 means required bytes missing/mismatching. Invalid or unsafe paths exit 1.

## Fetch missing assets

    node vendor-install.mjs --root <absolute-existing-project-directory>

The root must exist and support hard links (same filesystem). The installer accepts only the fixed manifest SHA-256, known version-pinned HTTPS source paths and canonical relative destinations under ui/assets/vendor. It rejects path traversal, symlinks/junctions, duplicate case-insensitive paths, redirects, oversized downloads, incorrect sizes and SHA-256. It downloads into a private staging folder inside the explicit root, validates all bytes before creating any destination links, and uses atomic fail-if-exists hard links. All already-correct files are skipped. Any mismatched existing file stops the run without overwriting it or fetching anything; recover it only after explicit review/moving it elsewhere. No automated elevated permissions or repair. A transfer failure does not affect existing files. Do not run concurrently with other processes modifying this checkout.

The authoritative checked manifest is versioned together with this tool. Do not update its source paths, hashes or bytes unless you've independently verified the new release metadata and notices, then update manifest pin and tests. No fallback CDN or unpinned version. No downloaded code executed by the installer. Preserve each license file exactly, especially composite DOMPurify and Marked notices. The upstream bundle dependency notice inventory is still a separate release/redistribution review gate; fetching original artifacts is not legal clearance. Actual production deployment is a separate controlled operation.

## Local offline test

    node --test vendor-install.test.mjs

Tests use only tiny synthetic fixtures and mock fetch. An actual download check, if desired, should run in an isolated temporary checkout on the designated Linux VM, never the development laptop or live application directory.
