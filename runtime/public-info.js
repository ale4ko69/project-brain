"use strict";
const fs = require("node:fs"), path = require("node:path");
const {createHash} = require("node:crypto");
const {MARKER,renderNavigation}=require("./navigation");

const NOTICE_FILES = Object.freeze([
  ["/about/license", "Project Brain — MIT license", "LICENSE"],
  ["/about/third-party", "Third-party notices and license inventory", "docs/third-party.md"],
  ["/about/third-party-dependencies", "Embedding worker dependency inventory", "docs/third-party-dependencies.md"],
  ["/about/notices/dompurify", "DOMPurify — original license", "ui/assets/vendor/dompurify-LICENSE.txt"],
  ["/about/notices/marked", "Marked — original license", "ui/assets/vendor/marked-LICENSE.txt"],
  ["/about/notices/mermaid", "Mermaid — original license", "ui/assets/vendor/mermaid-LICENSE.txt"],
  ["/about/notices/gridjs", "Grid.js — original license", "ui/assets/vendor/gridjs/LICENSE"],
  ["/about/notices/shoelace", "Shoelace — original license", "ui/assets/vendor/shoelace/LICENSE.md"]
]);
const SHARED_IDENTITY_FILES = ["package.json", "runtime/http-handler.js", "runtime/public-info.js", "ui/ui-chat.html", "ui/assets/ui-chat.js"];
const PROFILE_IDENTITY_FILES = Object.freeze({
  production: Object.freeze(["standalone/index.js", "standalone/ui.js", "standalone/ui-login.html", "standalone/ui-login.js", "standalone/ui-password-setup.html", "standalone/ui-password-setup.js"]),
  demo: Object.freeze(["demo/index.js", "demo/retrieval-admission.js", "demo/ui-login.html", "demo/ui-login.js"])
});
const PROFILE_BRANCH = Object.freeze({production:"main", demo:"demo"});
const PLACEHOLDER = '<div class="db-release-version" id="deployedVersion" hidden aria-label="Deployed version"></div>';
function escapeHtml(value) { return String(value).replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"})[c]); }
function readFixed(root, relative, max = 4 * 1024 * 1024) {
  try {
    const file = path.join(root, relative);
    if (fs.realpathSync(file) !== file) return null;
    const stat = fs.statSync(file);
    if (!stat.isFile() || stat.size > max) return null;
    return fs.readFileSync(file);
  } catch { return null; }
}
function readJson(root, relative) {
  try { const data = readFixed(root, relative); return data ? JSON.parse(data.toString("utf8")) : null; } catch { return null; }
}
function releaseIdentity(root, profile) {
  const pkg = readJson(root, "package.json");
  const version = pkg?.name === "project-brain" && typeof pkg.version === "string" &&
    /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/.test(pkg.version) &&
    pkg.version.length <= 100 ? pkg.version : null;
  const stage = readJson(root, "stage.json");
  const validStage = version && stage?.format === 1 && stage.activation === false &&
    stage.profile === profile && stage.branch === PROFILE_BRANCH[profile] &&
    typeof stage.commit === "string" && /^[a-f0-9]{40}$/.test(stage.commit) && Array.isArray(stage.files) &&
    [...SHARED_IDENTITY_FILES, ...PROFILE_IDENTITY_FILES[profile]].every(relative => {
      const matches = stage.files.filter(entry => entry?.path === relative);
      const data = readFixed(root, relative);
      return matches.length === 1 && data !== null && matches[0].bytes === data.length &&
        matches[0].sha256 === createHash("sha256").update(data).digest("hex");
    });
  return Object.freeze({version, revision: validStage ? stage.commit : null});
}
function createPublicInfo(profile, sourceRoot = path.resolve(__dirname, "..")) {
  if (typeof profile !== "string" || !Object.hasOwn(PROFILE_IDENTITY_FILES, profile)) throw Error("Explicit release identity profile required");
  const root = fs.realpathSync(sourceRoot), identity = releaseIdentity(root, profile);
  const version = identity.version ? "Version " + identity.version : "Version unavailable";
  const label = escapeHtml(version + (identity.revision ? " · " + identity.revision.slice(0, 12) : ""));
  const aboutLink = '<a href="/about">About &amp; notices</a>';
  function noticeRows(files) {
    return files.map(([url, title, relative]) => {
      const content = readFixed(root, relative);
      return '<li>' + (content ? '<a href="' + url + '">' + escapeHtml(title) + '</a>' : escapeHtml(title) + ' (unavailable in this installation)') + '</li>';
    }).join("");
  }
  function licenseNotices() {
    return '<ul class="about-license-primary">'+noticeRows(NOTICE_FILES.slice(0,1))+'</ul><details class="about-notices"><summary>Third-party notices &amp; libraries</summary><ul>'+noticeRows(NOTICE_FILES.slice(1))+'</ul></details>';
  }
  const licenseSummary="Project Brain is distributed under the MIT license. This page lists bundled license notices and documented third-party dependencies, including reference runtime dependencies and outstanding notice gaps; it does not claim independent services are bundled or that every dependency has been cleared.";
  function renderShell(html,navigation=null) {
    let shell=html.replace(PLACEHOLDER, '<div class="db-release-version" id="deployedVersion" aria-label="Deployed version"><span>' + label + '</span><span>' + aboutLink + '</span></div>');
    if(shell.includes(MARKER)){const markup=renderNavigation(navigation||{});shell=shell.replace(MARKER,markup);if(markup)shell=shell.replace("</head>",'<script defer src="/preview-assets/navigation.js"></script></head>');}
    if(!shell.includes('id="chatLayout"')&&!shell.includes('class="db-layout local-settings-layout"'))return shell;
    return shell.replace('</body>','<sl-dialog id="aboutDialog" class="db-dialog db-about-dialog" label="About Project Brain"><div class="demo-help-body"><dl><dt>Package version</dt><dd>'+escapeHtml(identity.version??"Unavailable")+'</dd><dt>Source revision</dt><dd><code>'+escapeHtml(identity.revision??"Unavailable (no matching staged release manifest)")+'</code></dd></dl><p>'+licenseSummary+'</p><h3>Licenses</h3>'+licenseNotices()+'</div><sl-button slot="footer" id="closeAboutFooter">Close</sl-button></sl-dialog></body>');
  }
  function page() {
    return '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>About Project Brain</title><link rel="icon" href="/preview-assets/project-brain-favicon.svg"><link rel="stylesheet" href="/preview-assets/style.css"><link rel="stylesheet" href="/preview-assets/shell.css"></head><body class="pb-about"><main class="pb-about-card"><header><img src="/preview-assets/project-brain.svg" alt=""><h1>About Project Brain</h1></header><dl><dt>Package version</dt><dd>' + escapeHtml(identity.version ?? "Unavailable") + '</dd><dt>Source revision</dt><dd><code>' + escapeHtml(identity.revision ?? "Unavailable (no matching staged release manifest)") + '</code></dd></dl><p>Project Brain is distributed under the MIT license. This page lists bundled license notices and documented third-party dependencies, including reference runtime dependencies and outstanding notice gaps; it does not claim independent services are bundled or that every dependency has been cleared.</p><h2>Licenses</h2>' + licenseNotices() + '<p><a href="/">Return to Project Brain</a></p></main></body></html>';
  }
  function route(url) {
    if (url === "/about") return {status:200, body:page(), type:"text/html"};
    const notice = NOTICE_FILES.find(entry => entry[0] === url);
    if (!notice) return null;
    const data = readFixed(root, notice[2]);
    return data ? {status:200, body:data.toString("utf8"), type:"text/plain"} :
      {status:404, body:"Notice unavailable", type:"text/plain"};
  }
  return {identity, renderShell, route};
}
module.exports = {createPublicInfo};
