# Project Brain hosted demo runtime

See [architecture](../docs/architecture.md), [operations](../docs/operations.md), and [configuration](../docs/configuration.md). Use fresh isolated stores and explicit configuration. Runtime source is taken from the verified standalone application; private deployment files, existing databases and credentials are not included.

This permanent `demo` branch is separately published; never use it as the default local installation. With reviewed private configuration and prepared data, hosted operators use explicit `npm run start:demo` (identical to the existing systemd command `node demo/index.js serve`) or the separate `npm run index:demo`. No bare npm start/index launches a hosted process. Source staging via `npm run publish:demo` is not activation. For private project installation use `main`.

The hosted embedding launcher is explicit: `npm run embedding:demo` is equivalent to the existing direct supervised command `node demo/bge-worker.mjs` and accepts legacy deployment configuration aliases. The neutral `npm run embedding` command is kept for isolated local tests and uses only canonical owner inputs. Neither command installs model artifacts or starts Chroma.
