# Project Brain Chrome Extension

A minimal Manifest V3 read-only knowledge client using the same [SDK](../sdk/README.md) and [knowledge API](../api/README.md) as other integrations. It connects only to a host you configure, verifies capabilities, searches an authorized source and reads the exact indexed page cited by search. It does not scrape visited websites, inspect tabs, record history, read cookies, inject content scripts, collect analytics, generate AI answers, scan sources or change server data.

## Build and load unpacked

Use Node.js 24 and a Project Brain checkout. No extension dependencies or browser installation are performed by the build. From the repository root, use a new output directory outside the checkout with an existing parent:

```sh
node chrome-extension/build.mjs --out /tmp/project-brain-extension-0.1.0
```

On Windows PowerShell:

```powershell
node chrome-extension/build.mjs --out "$env:TEMP\project-brain-extension-0.1.0"
```

The build copies only the reviewed extension files, repository SDK, existing Project Brain shell styles/logo/icon and license, and creates `checksums.sha256`. It refuses an existing output directory. The same source revision produces the same file bytes and checksums. Linux/macOS users can run `sha256sum -c checksums.sha256` from the generated directory (on macOS with no `sha256sum`, use `shasum -a 256 -c checksums.sha256`); on Windows use `Get-FileHash -Algorithm SHA256 <file>` and compare against the manifest. Do not load an unverified archive from an unknown source. This is an unpacked development installation, not a Chrome Web Store publication.

### Build a versioned ZIP for distribution

The ZIP builder reuses that exact reviewed unpacked build. It additionally requires Python 3 (standard library only; no pip packages or network calls). From the repository root:

```sh
node chrome-extension/build-zip.mjs --out /tmp/project-brain-chrome-release-0.1.0
```

On Windows PowerShell:

```powershell
node chrome-extension/build-zip.mjs --out "$env:TEMP\project-brain-chrome-release-0.1.0" --python python
```

If Python has a different executable name or path, supply it with `--python <executable>`. The output directory must be new, outside the checkout. Version comes from `manifest.json`; the output consists of:

- `project-brain-chrome-extension-0.1.0.zip` (versioned, extractable extension; actual filename follows the manifest version).
- `project-brain-chrome-extension-0.1.0.zip.sha256` (SHA-256 of the entire archive).
- `artifact-manifest.json` (archive version, exact filename, byte count, SHA-256, and each member's path, byte count and hash).

ZIP contents are sorted, fixed-timestamp regular files, stored without compression so repeated builds from identical source bytes produce identical ZIP bytes. The developer-only builder, test files, local databases, credentials and private configuration are not included. The archive has `manifest.json` at its root and can be extracted directly into a new directory.

Before extraction, verify the ZIP against an independently obtained trusted release checksum or trusted build manifest. For example, run `sha256sum -c project-brain-chrome-extension-0.1.0.zip.sha256` in the output directory (macOS: `shasum -a 256 -c ...`); on Windows compare `Get-FileHash -Algorithm SHA256 project-brain-chrome-extension-0.1.0.zip` to the sidecar. A checksum from the same untrusted source is not a signature or authenticity guarantee. Extract the verified ZIP into a new folder, optionally verify its internal `checksums.sha256`, then follow the **Load unpacked** steps below. This is an actual buildable, versioned local artifact; no public download URL, release upload, signature, or Web Store publication is implied until separately published and verified.

1. In Chrome, open `chrome://extensions`, enable **Developer mode**, select **Load unpacked**, and choose the built directory containing `manifest.json` (not this source folder).
2. Pin the Project Brain icon if desired and open it. Enter your exact trusted host endpoint, e.g. `https://<your-host>/api/knowledge/v1`, and the scoped bearer credential issued by that host. The example is a placeholder, not a working service.
3. Select **Connect and grant host access**; approve only the specific configured host. The popup checks version 1 capabilities before enabling search. The extension uses HTTPS; explicit loopback HTTP `127.0.0.1` is for local testing only and does not permit arbitrary remote HTTP.
4. Enter the source slug your host authorized and a search query. Select **Read indexed page** on a matching citation to retrieve that exact revision's stored snapshot. Results are rendered as plain text, not executable HTML or Markdown.
5. Use **Disconnect and remove host access** to end the connection and revoke that host permission. Closing the popup discards the credential and displayed data; Chrome can retain the separately granted host permission until you remove it in the extension's Details / Site access settings. No endpoint or token is saved by the extension. To update, build a fresh directory from the reviewed new revision and load it; remove the old version/permissions. To uninstall, choose **Remove** in `chrome://extensions`.

## Permissions and security

Manifest has no required host permissions, storage, tabs, cookies, history, scripting, background worker or content scripts. Chrome needs the optional HTTPS declaration `https://*/*` for hosts discovered at runtime, as documented in [Chrome's permissions API](https://developer.chrome.com/docs/extensions/reference/api/permissions); the code requests only the concrete hostname pattern from the user's explicit Connect action. The additional optional pattern is `http://127.0.0.1/*` for local test use. Chrome host grants are hostname/scheme-level, not path/port-level. The actual SDK traffic is restricted to the exact configured endpoint origin/port and three known paths. Never grant a broad “all websites” override. The extension checks host permission before and after each read, refuses redirects and cookies, and clears memory on disconnect. Neither credentials nor query data are persisted or logged. Credentials are supplied in memory only and not echoed in output; a compromised response containing the credential is rejected.

## Verification and troubleshooting

```sh
npm --prefix mcp ci --ignore-scripts --no-audit --no-fund
node --test chrome-extension/test/extension.test.js chrome-extension/test/zip.test.js
```

Tests build both unpacked and ZIP artifacts twice and compare all bytes/checksums, independently extract the ZIP and validate every file/hash, reject traversal/symlinks/overwrite, check the exact manifest and permission request scope, and exercise the built connection module using a real synthetic loopback HTTP API, SQLite FTS data and mocked Chrome permissions. Tests also cover denied/revoked permissions, denied source, stale authorization, invalid endpoint/credential and credential echo suppression. They do not open a live external API or install into a user's browser. Actual Chrome popup UI, permission prompt and unpacked installation have **not** been exercised in a browser yet; perform those steps on a disposable browser profile before release. The cloud test environment lacked a usable installed Chromium binary. No Web Store listing, hosted ZIP download or live host integration is claimed.

- If connection fails: ensure the API is activated by the host with verified bearer issuance and current source ACLs; a web login alone is not an API credential. Check endpoint exact path and HTTPS certificate. Never disable browser security to make it work.
- If Chrome denies access: review the exact requested host in that extension's permissions and connect again explicitly. If the popup closes during a permission prompt, open its own `chrome-extension://<extension-id>/popup.html` page from the installed extension in a separate tab and retry the explicit Connect action; verify this behavior in your Chrome version.
- If search/page returns denied or unavailable: check your host's grant, source slug and current index revision; do not bypass authentication or retry indiscriminately. Search again for a current citation. Requests have a 15-second timeout.

The host API must be mounted, authenticated, rate limited and acceptance-tested independently. This extension does not create a replacement login system or grant source access. Demo restrictions must still be enforced by the actual host. See the [API guide](../api/README.md) for the integration prerequisites.

## Private standalone loopback host (verified server contract)

For local use, the owner can activate the optional locked knowledge API and issue a scoped `chrome-extension` grant bound to the exact installed extension ID from `chrome://extensions`. See [standalone activation and grant routes](../api/README.md#verified-standalone-loopback-activation). Once issued, enter the exact `http://127.0.0.1:<port>/api/knowledge/v1` endpoint and that one-time credential, enable explicit local HTTP opt-in, and select Connect. This is not a hosted demo login. The local HTTP server has tested exact-origin CORS and denial with synthetic Chrome-extension request headers; actual Chrome installation, permission prompt and browser-side call still require disposable-profile verification. No remote host activation is implied.

For the private standalone workspace, the owner can use **Integrations** in the chat gear menu. It shows an exact operator build command for `<private-runtime-dir>/chrome-extension-release` (new owner-only directory). Build it manually; the page never builds or downloads dependencies on its own. When all three artifacts in that fixed directory match the current approved extension files exactly, the page provides authenticated ZIP, SHA-256 and manifest downloads. Each download is reverified and fails closed if an artifact changes. If the directory is absent or invalid, only the build guide is shown. To replace an invalid or older operator artifact, move it to a private backup outside this fixed location and build fresh; no automatic deletion or overwrite is performed. This is a private local download, not a public release URL.
