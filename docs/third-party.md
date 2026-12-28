# Third-party notices

Project Brain's own work approved for distribution is licensed under the [MIT License](../LICENSE). Third-party software, icons and model weights remain subject to their own terms. This inventory is not a relicensing or a legal clearance.

## Browser assets installed from upstream

The source repository retains the five original license files, while executable browser bundles are downloaded during setup by the [hash-pinned vendor installer](../tools/vendor/README.md). The [manifest](../tools/vendor/vendor-manifest.json) identifies exact upstream versioned URLs, SHA-256 and sizes. The verified reference runtime uses the following assets.

| Component | Purpose | License | Original notice |
| --- | --- | --- | --- |
| [DOMPurify](https://github.com/cure53/DOMPurify) 3.1.6 | Sanitizes rendered HTML | Apache-2.0 OR MPL-2.0 | [License](../ui/assets/vendor/dompurify-LICENSE.txt) |
| [Marked](https://github.com/markedjs/marked) 15.0.12 | Markdown rendering | MIT; retained BSD-form notice | [License](../ui/assets/vendor/marked-LICENSE.txt) |
| [Mermaid](https://github.com/mermaid-js/mermaid) 10.9.8 | Diagram rendering | MIT; bundled dependencies may have separate terms | [License](../ui/assets/vendor/mermaid-LICENSE.txt) |
| [Grid.js](https://github.com/grid-js/gridjs) 6.2.0 | Data tables | MIT | [License](../ui/assets/vendor/gridjs/LICENSE) |
| [Shoelace](https://github.com/shoelace-style/shoelace) 2.20.1 | Accessible web components | MIT | [License](../ui/assets/vendor/shoelace/LICENSE.md) |

The verified Mermaid 10.9.8 bundle matches the [CDNJS release SRI metadata](https://api.cdnjs.com/libraries/mermaid/10.9.8?fields=sri). Grid.js 6.2.0 assets and license match all three files against [upstream package metadata](https://unpkg.com/gridjs@6.2.0/?meta). The 75 Shoelace CDN assets and license match [upstream 2.20.1 metadata](https://unpkg.com/@shoelace-style/shoelace@2.20.1/?meta). Exact version and bytes are verified; the complete notice obligations of dependencies embedded in the bundles still require reconciliation. Preserve the full original texts and license banners.

## Reference runtime

The working application uses Node.js built-in HTTP and SQLite modules; it does not install Express, better-sqlite3 or a backend node_modules tree. Its independently installed services are not part of the repository's MIT license.

| Component | Role and observed version | License / evidence |
| --- | --- | --- |
| [Node.js](https://nodejs.org/) 24.24.0 | Application and embedding worker runtime; includes V8 13.6.233.17-node.66 | Full Node distribution LICENSE exists; bundled terms apply |
| [SQLite](https://sqlite.org/) 3.54.1 | Built-in Node SQLite, full-text and graph/chat storage | Distributed with Node; retain Node notices |
| [Python](https://www.python.org/) 3.13.5 | Standard-library AST extraction for code graph indexing | Independently installed; no additional Python dependency stack claimed |
| [Chroma](https://github.com/chroma-core/chroma) | Vector index/search, independent native service | Image tag 1.5.9, native executable reports 1.4.4 and API 1.0.0; exact image notice provenance still unverified |
| [Transformers.js](https://github.com/huggingface/transformers.js) 3.8.1 | Separate embedding worker | Apache-2.0 (installed notice verified) |
| [ONNX Runtime](https://github.com/microsoft/onnxruntime) 1.21.0 | Local inference | MIT declared; native notices need reconciliation |
| [BGE](https://huggingface.co/BAAI/bge-small-en-v1.5) / [Xenova conversion](https://huggingface.co/Xenova/bge-small-en-v1.5) | 384-dimensional text embeddings | Local model files have no confirmed model-card/weight license metadata; obtain pinned source and notices before redistributing |
| [OpenAI API](https://platform.openai.com/) | Configurable external answer model | External service, governed by applicable provider terms |

Docker, Git and an ingress proxy are independently installed infrastructure, not distributed with the application. This reference deployment does not package Node, Python, container images, installed worker dependencies or model weights into the repository.

See the [complete observed embedding dependency inventory](third-party-dependencies.md), including declared package licenses and missing standalone notices.

## Optional MCP adapter

The separate [MCP component](../mcp/README.md) pins the official [MCP TypeScript SDK](https://github.com/modelcontextprotocol/typescript-sdk) 1.32.3 (MIT) and [Zod](https://github.com/colinhacks/zod) 4.6.7 (MIT). The package lock records independently installed transitive dependencies, exact versions, integrity hashes and declared licenses. The source artifact does not bundle the dependency tree; retain all original installed notices, and reconcile dependency attribution before redistributing a built MCP package. The local stdio fixture is testing only, not a deployed endpoint.

## Optional SMTP runtime

The separate [SMTP dependency lock](../shared/smtp-runtime/package-lock.json) pins [Nodemailer](https://github.com/nodemailer/nodemailer) 11.4.1 (MIT-0, as declared in its package manifest). The optional owner OTP adapter installs this independently; the source artifact does not include its installed package files. Retain the original upstream license if redistributing the dependency. See [access configuration](access.md).

## Retained local manifests and historical assets

The local development manifests define better-sqlite3, dotenv, Express, express-session, session-file-store and ws. An older embedding experiment declares @xenova/transformers 2.17.2 and Express. These declarations are not the active backend or embedding worker dependency inventory. Retained Apache ECharts, Lucide, Popper and Tippy assets are not included in the proposed current runtime allowlist. Any future restoration or redistribution requires a fresh dependency and provenance review. Keep original notices wherever their corresponding artifacts are included.

## Redistribution checklist

- Confirm the ownership and redistribution rights of every first-party file. Exclude proprietary historical sources, private data, configuration and credentials.
- Preserve all installed upstream license and attribution texts, including notices required by embedded dependencies. Resolve the remaining embedded dependency attribution gaps before redistributing those artifacts. The source repository does not redistribute the built bundles.
- Do not redistribute installed package trees, container layers, native binaries or model weights without their exact upstream provenance and applicable notices. Prefer original upstream installation channels.
- Reconcile the final release manifest with this inventory. Review dependencies and notice obligations when the release changes.

This document does not grant additional rights, guarantees or trademarks; the original terms govern each component.

Optional JS/TS graph parser: [Babel parser](https://babeljs.io/docs/babel-parser/) 7.28.5 (MIT), with exact transitive versions and integrity in [private optional graph-runtime lock](../shared/graph-runtime/package-lock.json). Install with npm ci only on explicit operator opt-in; retain all original MIT dependency license files when redistributing installed packages.
