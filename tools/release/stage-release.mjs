import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const PROFILE_BRANCH = Object.freeze({ production: "main", demo: "demo" });
const SHA = /^[0-9a-f]{40}$/;
const SAFE_ID = /^[a-z][a-z0-9-]{0,63}$/;
const RESERVED = new Set(["stage.json"]);
const MAX_FILE_BYTES = 100 * 1024 ** 2;
const MAX_ARTIFACT_BYTES = 512 * 1024 ** 2;
const EXACT_KEYS = ["branch", "files", "profile", "repository", "targetId"];

function fail(message) { throw new Error(message); }
function git(repo, ...args) {
  const result = spawnSync("git", ["-C", repo, "-c", "protocol.ext.allow=never", ...args], {
    env: { ...process.env, GIT_TERMINAL_PROMPT: "0", GIT_OPTIONAL_LOCKS: "0" },
    timeout: 30_000, maxBuffer: MAX_FILE_BYTES + 1024,
  });
  if (result.error || result.status !== 0) fail("Git operation failed: " + args[0]);
  return result.stdout;
}
const text = (value) => value.toString("utf8").trim();
function outside(repo, candidate) {
  const rel = path.relative(repo, candidate);
  if (rel === "" || (!rel.startsWith(".." + path.sep) && rel !== ".." && !path.isAbsolute(rel))) {
    fail("Config and output must be outside the checkout");
  }
}
function configFor(file, profile, target) {
  let cfg;
  try { cfg = JSON.parse(fs.readFileSync(file, "utf8")); }
  catch { fail("Invalid external release config"); }
  if (!cfg || typeof cfg !== "object" || Array.isArray(cfg) ||
      JSON.stringify(Object.keys(cfg).sort()) !== JSON.stringify(EXACT_KEYS)) fail("Unexpected config fields");
  if (cfg.profile !== profile || cfg.branch !== PROFILE_BRANCH[profile] ||
      !SAFE_ID.test(cfg.targetId) || cfg.targetId !== target) fail("Target/profile/branch mismatch");
  if (profile === "production" && target === "hosted-demo") fail("Reserved hosted-demo target requires demo profile");
  if (typeof cfg.repository !== "string") fail("Explicit repository required");
  if (cfg.repository.startsWith("https://")) {
    let url;
    try { url = new URL(cfg.repository); } catch { fail("Invalid repository URL"); }
    if (url.username || url.password || url.search || url.hash) fail("Repository URL must be credential-free");
  } else if (!path.isAbsolute(cfg.repository)) {
    fail("Repository must be HTTPS or an absolute local Git remote");
  }
  if (!Array.isArray(cfg.files) || !cfg.files.length || cfg.files.length > 10000) fail("Explicit nonempty file allowlist required");
  const folded = new Set();
  for (const file of cfg.files) {
    if (typeof file !== "string" || !file || file.length > 300 ||
        file.split("/").some((segment) => !/^[A-Za-z0-9._-]+$/.test(segment) || segment === "." || segment === "..") ||
        RESERVED.has(file.toLowerCase()) || /(?:^|\/)(?:\.git|\.ssh|\.codex|node_modules|backups?|logs?|data|db)(?:\/|$)/i.test(file) ||
        /^docs\/(?:internal|backlog)(?:\/|$)/i.test(file) ||
        /(?:^|\/)\.env(?:\.|$)/i.test(file) && file.toLowerCase() !== ".env.example" ||
        /(?:^|\/)(?:env\.local|id_rsa|id_ed25519)(?:$|\.)|\.(?:sqlite3?|db|pem|key|pfx|log)$/i.test(file)) fail("Unsafe allowlist path");
    const lower = file.toLowerCase();
    if (folded.has(lower)) fail("Duplicate or case-colliding allowlist path");
    folded.add(lower);
  }
  return cfg;
}
function assertPinned(repo, cfg, expected) {
  if (text(git(repo, "symbolic-ref", "--short", "HEAD")) !== cfg.branch) fail("Wrong checkout branch");
  if (text(git(repo, "rev-parse", "HEAD")) !== expected) fail("Checkout commit differs from requested SHA");
  if (git(repo, "status", "--porcelain=v1", "--untracked-files=all").length) fail("Dirty working tree");
  if (text(git(repo, "remote", "get-url", "origin")) !== cfg.repository) fail("Repository/origin mismatch");
  const remote = text(git(repo, "ls-remote", "--exit-code", "origin", "refs/heads/" + cfg.branch));
  if (remote !== expected + "\trefs/heads/" + cfg.branch) fail("Remote branch moved or is not pinned");
}
function approvedTree(repo, expected, files) {
  const entries = new Map();
  for (const line of git(repo, "ls-tree", "-r", "-z", "--full-tree", expected).toString("utf8").split("\0").filter(Boolean)) {
    const match = /^([0-9]+) ([a-z]+) ([0-9a-f]{40})\t(.+)$/.exec(line);
    if (match) entries.set(match[4], { mode: match[1], type: match[2], oid: match[3] });
  }
  let total = 0;
  return [...files].sort().map((file) => {
    const entry = entries.get(file);
    if (!entry || entry.type !== "blob" || !["100644", "100755"].includes(entry.mode)) fail("Allowlisted path is missing or not a regular tracked file: " + file);
    const size = Number(text(git(repo, "cat-file", "-s", entry.oid)));
    if (!Number.isSafeInteger(size) || size < 0 || size > MAX_FILE_BYTES || (total += size) > MAX_ARTIFACT_BYTES) fail("Artifact size limit exceeded");
    return { file, ...entry, size };
  });
}
function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i];
    if (!["--repo", "--config", "--target", "--commit", "--output", "--stage"].includes(flag) || flag in args) fail("Invalid or duplicate argument: " + flag);
    if (flag === "--stage") args[flag] = true;
    else {
      const value = argv[++i];
      if (!value || value.startsWith("--")) fail("Missing value for " + flag);
      args[flag] = value;
    }
  }
  for (const flag of ["--repo", "--config", "--target", "--commit", "--output"]) if (!args[flag]) fail("Required argument: " + flag);
  return args;
}
export function stageRelease(profile, argv) {
  if (!Object.hasOwn(PROFILE_BRANCH, profile)) fail("Unknown release profile");
  const args = parseArgs(argv);
  const expected = args["--commit"];
  const target = args["--target"];
  if (!SHA.test(expected) || !SAFE_ID.test(target)) fail("Full commit SHA and valid target ID required");
  const repo = fs.realpathSync(args["--repo"]);
  if (fs.realpathSync(text(git(repo, "rev-parse", "--show-toplevel"))) !== repo) fail("Specify the checkout root");
  const configPath = fs.realpathSync(args["--config"]);
  const output = fs.realpathSync(args["--output"]);
  if (!fs.statSync(configPath).isFile() || !fs.statSync(output).isDirectory()) fail("External config file and existing output directory required");
  outside(repo, configPath); outside(repo, output);
  const cfg = configFor(configPath, profile, target);
  assertPinned(repo, cfg, expected);
  const entries = approvedTree(repo, expected, cfg.files);
  const finalPath = path.join(output, "project-brain-" + profile + "-" + expected);
  const summary = { profile, branch: cfg.branch, commit: expected, targetId: target, files: entries.length, activation: false };
  if (!args["--stage"]) return { ...summary, staged: false, path: finalPath };
  const lock = finalPath + ".lock";
  fs.mkdirSync(lock, { mode: 0o700 });
  let temp;
  try {
    if (fs.existsSync(finalPath)) fail("Artifact already exists; select another output directory");
    temp = fs.mkdtempSync(path.join(output, "." + profile + "-stage-"));
    const manifest = [];
    for (const { file, oid, mode, size } of entries) {
      const value = git(repo, "cat-file", "blob", oid);
      if (value.length !== size) fail("Git blob size mismatch");
      const destination = path.join(temp, ...file.split("/"));
      fs.mkdirSync(path.dirname(destination), { recursive: true });
      fs.writeFileSync(destination, value, { mode: mode === "100755" ? 0o755 : 0o644, flag: "wx" });
      manifest.push({ path: file, mode, bytes: size, sha256: createHash("sha256").update(value).digest("hex") });
    }
    fs.writeFileSync(path.join(temp, "stage.json"), JSON.stringify({
      format: 1, profile, branch: cfg.branch, commit: expected, targetId: target, activation: false, files: manifest,
    }, null, 2) + "\n", { mode: 0o600, flag: "wx" });
    assertPinned(repo, cfg, expected);
    if (fs.existsSync(finalPath)) fail("Artifact already exists");
    fs.renameSync(temp, finalPath);
    temp = undefined;
    return { ...summary, staged: true, path: finalPath };
  } finally {
    if (temp) fs.rmSync(temp, { recursive: true, force: true });
    fs.rmdirSync(lock);
  }
}
export function run(profile) {
  try { console.log(JSON.stringify(stageRelease(profile, process.argv.slice(2)))); }
  catch (error) { console.error("Release staging refused: " + error.message); process.exitCode = 1; }
}
