const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const { createHash } = require("node:crypto");

const scripts = path.resolve(__dirname, "../tools/release");
function command(cwd, program, args) {
  return spawnSync(program, args, { cwd, encoding: "utf8", env: {
    ...process.env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_AUTHOR_NAME: "Release fixture", GIT_AUTHOR_EMAIL: "fixture@example.invalid",
    GIT_COMMITTER_NAME: "Release fixture", GIT_COMMITTER_EMAIL: "fixture@example.invalid",
  }});
}
function git(cwd, ...args) {
  const result = command(cwd, "git", args);
  assert.equal(result.status, 0, result.stderr);
  return result.stdout.trim();
}
function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "pb-release-fixture-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const remote = path.join(root, "remote.git");
  const repo = path.join(root, "checkout");
  const output = path.join(root, "artifacts");
  fs.mkdirSync(output);
  git(root, "init", "--bare", "--initial-branch=main", remote);
  git(root, "clone", remote, repo);
  fs.writeFileSync(path.join(repo, "app.txt"), "production\n");
  fs.writeFileSync(path.join(repo, ".gitignore"), "env.local\n");
  git(repo, "add", "app.txt", ".gitignore");
  git(repo, "commit", "-m", "main fixture");
  const main = git(repo, "rev-parse", "HEAD");
  git(repo, "push", "-u", "origin", "main");
  git(repo, "checkout", "-b", "demo");
  fs.writeFileSync(path.join(repo, "app.txt"), "demonstration\n");
  git(repo, "add", "app.txt");
  git(repo, "commit", "-m", "demo fixture");
  const demo = git(repo, "rev-parse", "HEAD");
  git(repo, "push", "-u", "origin", "demo");
  fs.writeFileSync(path.join(repo, "env.local"), "not-for-publication\n");
  const configuration = (profile, extra = {}) => {
    const config = path.join(root, profile + ".json");
    const branch = profile === "production" ? "main" : "demo";
    fs.writeFileSync(config, JSON.stringify({ profile, branch, targetId: profile + "-fixture", repository: remote, files: ["app.txt"], ...extra }));
    return config;
  };
  function run(profile, opts = {}) {
    const args = [
      path.join(scripts, "publish-" + profile + ".mjs"),
      "--repo", repo, "--config", opts.config || configuration(profile),
      "--target", opts.target || profile + "-fixture",
      "--commit", opts.commit || (profile === "production" ? main : demo),
      "--output", opts.output || output,
    ];
    if (opts.stage) args.push("--stage");
    return command(root, process.execPath, args);
  }
  return { root, remote, repo, output, main, demo, configuration, run };
}
function success(result) {
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout);
}
function refused(result, re) {
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, re);
}

test("demo default is dry-run only and never activates", (t) => {
  const f = fixture(t);
  const value = success(f.run("demo"));
  assert.equal(value.branch, "demo");
  assert.equal(value.commit, f.demo);
  assert.equal(value.activation, false);
  assert.equal(value.staged, false);
  assert.deepEqual(fs.readdirSync(f.output), []);
});
test("both profiles stage exact immutable branch bytes and provenance only", (t) => {
  const f = fixture(t);
  for (const [profile, branch, commit, expected] of [["demo", "demo", f.demo, "demonstration\n"], ["production", "main", f.main, "production\n"]]) {
    git(f.repo, "checkout", branch);
    const value = success(f.run(profile, { stage: true }));
    assert.equal(value.activation, false);
    assert.equal(value.staged, true);
    assert.equal(fs.readFileSync(path.join(value.path, "app.txt"), "utf8"), expected);
    assert.deepEqual(fs.readdirSync(value.path).sort(), ["app.txt", "stage.json"]);
    const manifest = JSON.parse(fs.readFileSync(path.join(value.path, "stage.json")));
    assert.equal(manifest.branch, branch);
    assert.equal(manifest.commit, commit);
    assert.equal(manifest.targetId, profile + "-fixture");
    assert.equal(manifest.activation, false);
    assert.equal(manifest.files[0].sha256, createHash("sha256").update(expected).digest("hex"));
    refused(f.run(profile, { stage: true }), /Artifact already exists/);
  }
});
test("wrong profile, branch, requested SHA and target are rejected", (t) => {
  const f = fixture(t);
  refused(f.run("production"), /Wrong checkout branch/);
  refused(f.run("demo", { config: f.configuration("production") }), /Target\/profile\/branch mismatch/);
  refused(f.run("demo", { target: "wrong" }), /Target\/profile\/branch mismatch/);
  refused(f.run("demo", { commit: f.main }), /Checkout commit differs/);
  assert.deepEqual(fs.readdirSync(f.output), []);
});
test("moved remote branch rejects a previously approved checkout", (t) => {
  const f = fixture(t);
  const other = path.join(f.root, "other");
  git(f.root, "clone", "-b", "demo", f.remote, other);
  fs.writeFileSync(path.join(other, "app.txt"), "new remote content\n");
  git(other, "add", "app.txt");
  git(other, "commit", "-m", "advance demo");
  git(other, "push", "origin", "demo");
  refused(f.run("demo", { stage: true }), /Remote branch moved/);
  assert.deepEqual(fs.readdirSync(f.output), []);
});
test("tracked edits and untracked files block staging", (t) => {
  const f = fixture(t);
  fs.writeFileSync(path.join(f.repo, "app.txt"), "dirty\n");
  refused(f.run("demo"), /Dirty working tree/);
  git(f.repo, "restore", "app.txt");
  fs.writeFileSync(path.join(f.repo, "untracked.txt"), "dirty\n");
  refused(f.run("demo"), /Dirty working tree/);
  assert.deepEqual(fs.readdirSync(f.output), []);
});
test("bad allowlist, wrong origin and output inside checkout fail closed", (t) => {
  const f = fixture(t);
  for (const files of [["../outside"], ["env.local"], ["app.txt", "APP.txt"], ["missing.txt"]]) {
    refused(f.run("demo", { config: f.configuration("demo", { files }) }), /Unsafe allowlist path|Duplicate or case-colliding|Allowlisted path is missing/);
  }
  refused(f.run("demo", { config: f.configuration("demo", { repository: path.join(f.root, "wrong.git") }) }), /Repository\/origin mismatch/);
  refused(f.run("demo", { output: f.repo }), /outside the checkout/);
  assert.deepEqual(fs.readdirSync(f.output), []);
});

test("production cannot stage to the reserved hosted demo target", (t) => {
  const f = fixture(t);
  git(f.repo, "checkout", "main");
  refused(f.run("production", {config: f.configuration("production", {targetId: "hosted-demo"}), target: "hosted-demo", stage: true}), /Reserved hosted-demo target/);
  assert.deepEqual(fs.readdirSync(f.output), []);
});
