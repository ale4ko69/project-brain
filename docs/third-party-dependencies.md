# Third-party dependency inventory

This appendix records the observed package metadata of the separate text-embedding worker used in the reference deployment on December 26, 2026. It is not a list of dependencies bundled into this repository, nor a grant of redistribution rights. Packages, binaries, model weights and container layers should be obtained from their original distribution channels; do not publish installed copies here.

The license column is the declaration from each installed package manifest. The notice column indicates whether a root-level license or notice file was observed. A missing file is a verification gap, not a finding that a license does not exist. The full native and embedded notice obligations remain applicable whenever binaries are redistributed.

## Embedding worker

| Package | Version | Declared license | Root-level notice file |
|---|---|---|---|
| @huggingface/jinja | 0.5.13 | MIT | Yes |
| @huggingface/transformers | 3.8.1 | Apache-2.0 | Yes; direct |
| @img/colour | 1.1.0 | MIT | Yes |
| @img/sharp-libvips-linux-x64 | 1.2.4 | LGPL-3.0-or-later | **Missing** |
| @img/sharp-linux-x64 | 0.34.5 | Apache-2.0 | Yes |
| @isaacs/fs-minipass | 4.0.1 | ISC | Yes |
| @protobufjs/aspromise | 1.1.2 | BSD-3-Clause | Yes |
| @protobufjs/base64 | 1.1.2 | BSD-3-Clause | Yes |
| @protobufjs/codegen | 2.0.5 | BSD-3-Clause | Yes |
| @protobufjs/eventemitter | 1.1.1 | BSD-3-Clause | Yes |
| @protobufjs/fetch | 1.1.1 | BSD-3-Clause | Yes |
| @protobufjs/float | 1.0.2 | BSD-3-Clause | Yes |
| @protobufjs/path | 1.1.2 | BSD-3-Clause | Yes |
| @protobufjs/pool | 1.1.0 | BSD-3-Clause | Yes |
| @protobufjs/utf8 | 1.1.1 | BSD-3-Clause | Yes |
| @types/node | 26.6.12 | MIT | Yes |
| boolean | 3.2.0 | MIT | Yes |
| chownr | 3.0.0 | BlueOak-1.0.0 | Yes |
| define-data-property | 1.1.4 | MIT | Yes |
| define-properties | 1.2.1 | MIT | Yes |
| detect-libc | 2.1.2 | Apache-2.0 | Yes |
| detect-node | 2.1.0 | MIT | Yes |
| es-define-property | 1.0.1 | MIT | Yes |
| es-errors | 1.3.0 | MIT | Yes |
| es6-error | 4.1.1 | MIT | Yes |
| escape-string-regexp | 4.0.0 | MIT | Yes |
| flatbuffers | 25.9.23 | Apache-2.0 | Yes |
| global-agent | 3.0.0 | BSD-3-Clause | Yes |
| globalthis | 1.0.4 | MIT | Yes |
| gopd | 1.2.0 | MIT | Yes |
| guid-typescript | 1.0.9 | ISC | **Missing** |
| has-property-descriptors | 1.0.2 | MIT | Yes |
| json-stringify-safe | 5.0.1 | ISC | Yes |
| long | 5.3.2 | Apache-2.0 | Yes |
| matcher | 3.0.0 | MIT | Yes |
| minipass | 7.1.3 | BlueOak-1.0.0 | Yes |
| minizlib | 3.1.0 | MIT | Yes |
| object-keys | 1.1.1 | MIT | Yes |
| onnxruntime-common | 1.21.0 | MIT | **Missing** |
| onnxruntime-common | 1.22.0-dev.20250409-89f8206ba4 | MIT | **Missing** |
| onnxruntime-node | 1.21.0 | MIT | **Missing** |
| onnxruntime-web | 1.22.0-dev.20250409-89f8206ba4 | MIT | **Missing** |
| platform | 1.3.6 | MIT | Yes |
| protobufjs | 7.6.6 | BSD-3-Clause | Yes |
| roarr | 2.15.4 | BSD-3-Clause | Yes |
| semver-compare | 1.0.0 | MIT | Yes |
| semver | 7.8.6 | ISC | Yes |
| serialize-error | 7.0.1 | MIT | Yes |
| sharp | 0.34.5 | Apache-2.0 | Yes |
| sprintf-js | 1.1.3 | BSD-3-Clause | Yes |
| tar | 7.5.24 | BlueOak-1.0.0 | Yes |
| type-fest | 0.13.1 | MIT OR CC0-1.0 | Yes |
| undici-types | 8.9.0 | MIT | Yes |
| yallist | 5.0.0 | BlueOak-1.0.0 | Yes |

54 distinct name/version npm entries (53 distinct package names; two onnxruntime-common versions), one direct and 53 transitive/optional installed entries.

The six package-version entries without observed standalone notices are the libvips wrapper, guid-typescript, two onnxruntime-common versions, onnxruntime-node and onnxruntime-web. Redistribution of native ONNX Runtime or libvips requires checking the corresponding upstream notices; libvips is declared LGPL-3.0-or-later. The reference worker's sole direct package is @huggingface/transformers 3.8.1; the rest are installed transitive, optional or type dependencies, not necessarily executed on the current CPU path.

See the [third-party overview](third-party.md) for browser bundles, external runtime services and outstanding attribution checks.
