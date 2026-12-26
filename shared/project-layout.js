"use strict";

// Independent, project-rooted filesystem contract. No directory or database is
// created by resolving configuration. Existing ancestors are checked for symlinks.
const path = require("node:path");
const fs = require("node:fs");
const PROJECT_ROOT = path.resolve(__dirname, "..");

function inside(root, candidate) {
  const rel = path.relative(root, candidate);
  return rel === "" || (!rel.startsWith(".." + path.sep) && rel !== ".." && !path.isAbsolute(rel));
}
function resolveInside(root, raw, label) {
  if (typeof raw !== "string" || !raw.trim() || raw.includes("\0")) throw new Error(label + ": path required");
  const value = raw.trim();
  if (/^[\\/]{2}/.test(value) || /^[A-Za-z]:[^\\/]/.test(value)) throw new Error(label + ": UNC/drive-relative paths are not allowed");
  const absolute = path.resolve(root, value);
  if (!inside(root, absolute)) throw new Error(label + ": path outside the project");
  // Do not follow existing symlinks/junctions out of the project.
  let cursor = absolute;
  while (!fs.existsSync(cursor)) {
    const parent = path.dirname(cursor);
    if (parent === cursor) throw new Error(label + ": no existing path ancestor");
    cursor = parent;
  }
  const actualRoot = fs.realpathSync(root);
  if (!inside(actualRoot, fs.realpathSync(cursor))) throw new Error(label + ": existing ancestor outside the project");
  const parts=path.relative(root,absolute).split(path.sep).filter(Boolean);
  if(process.platform==="win32" && parts.some(part=>/[:. ]$/.test(part)||part.includes(":")))throw new Error(label+": ambiguous Windows path");
  let current=root;
  for(const part of parts){current=path.join(current,part);try{if(fs.lstatSync(current).isSymbolicLink())throw new Error(label+": symlink/junction not allowed");}catch(err){if(err.code==="ENOENT")break;throw err;}}
  return absolute;
}
function envText(env, key) { return typeof env[key] === "string" ? env[key].trim() : ""; }
function readBoolean(env, key, fallback = false) {
  const raw = envText(env, key);
  if (!raw) return fallback;
  if (/^(true|1|yes|on)$/i.test(raw)) return true;
  if (/^(false|0|no|off)$/i.test(raw)) return false;
  throw new Error(key + ": expected a boolean");
}
function readInt(env, key, fallback, min = 0, max = Number.MAX_SAFE_INTEGER) {
  const raw = envText(env, key);
  if (!raw) return fallback;
  if (!/^\d+$/.test(raw)) throw new Error(key + ": expected an integer");
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < min || value > max) throw new Error(key + ": out of range");
  return value;
}
function createProjectLayout({ root = PROJECT_ROOT, env = process.env } = {}) {
  const projectRoot = path.resolve(root);
  if (!fs.statSync(projectRoot).isDirectory()) throw new Error("Project root must exist");
  const readPath = (key, fallback) => resolveInside(projectRoot, envText(env, key) || fallback, key);
  const dataPath = readPath("WIKI_DATA_PATH", "db");
  const researcherDataPath = readPath("RESEARCHER_DATA_PATH", "db");
  if (dataPath !== researcherDataPath) throw new Error("WIKI_DATA_PATH and RESEARCHER_DATA_PATH must share a directory");
  const dbPath = (key, filename) => {
    const resolved = readPath(key, path.join(dataPath, filename));
    if (path.dirname(resolved) !== dataPath || path.basename(resolved) !== filename) {
      throw new Error(key + ": must name " + filename + " in the shared data directory");
    }
    return resolved;
  };
  const wikiDbPath = dbPath("WIKI_DB_PATH", "wiki.db");
  const chatDbPath = dbPath("CHAT_DB_PATH", "chat.db");
  if (envText(env, "APP_DB_PATH") && readPath("APP_DB_PATH", chatDbPath) !== chatDbPath) {
    throw new Error("APP_DB_PATH conflicts with CHAT_DB_PATH");
  }
  const baseWikiDbPath = readPath("RESEARCHER_BASE_WIKI_DB_PATH", wikiDbPath);
  if (baseWikiDbPath !== wikiDbPath) throw new Error("RESEARCHER_BASE_WIKI_DB_PATH must match WIKI_DB_PATH");
  const codegraphDbPath = dbPath("CODEGRAPH_DB_PATH", "codegraph.db");
  const researcherConfigDbPath = dbPath("RESEARCHER_CONFIG_DB_PATH", "config.db");
  const statsDbPath = dbPath("STATS_DB_PATH", "stats.db");
  const runtimePath = readPath("RESEARCHER_RUNTIME_PATH", "runtime");
  const sourcePath = readPath("RESEARCHER_SOURCE_PATH", "sources");
  const codePath = readPath("RESEARCHER_CODE_PATH", sourcePath);
  if (!inside(sourcePath, codePath)) throw new Error("RESEARCHER_CODE_PATH must be within RESEARCHER_SOURCE_PATH");
  if (inside(dataPath, sourcePath) || inside(sourcePath, dataPath) || inside(runtimePath, sourcePath) ||
      inside(sourcePath, runtimePath) || inside(dataPath, runtimePath) || inside(runtimePath, dataPath)) {
    throw new Error("Data, runtime and source directories must be separate");
  }
  const runtimeChild = (key, fallback) => {
    const candidate = readPath(key, path.join(runtimePath, fallback));
    if (!inside(runtimePath, candidate) || runtimePath === candidate) throw new Error(key + ": must be within the runtime directory");
    return candidate;
  };
  const candidateDbPath = runtimeChild("RESEARCHER_CANDIDATE_DB_PATH", "wiki-candidate.db");
  if (path.extname(candidateDbPath).toLowerCase() !== ".db") throw new Error("Candidate database must use .db");
  const stagedWiki = envText(env, "WIKI_DB_NEW_PATH");
  const stagedGraph = envText(env, "CODEGRAPH_DB_NEW_PATH");
  const wikiDbNewPath = stagedWiki ? runtimeChild("WIKI_DB_NEW_PATH", "") : null;
  const codegraphDbNewPath = stagedGraph ? runtimeChild("CODEGRAPH_DB_NEW_PATH", "") : null;
  if ([wikiDbNewPath, codegraphDbNewPath].some(v => v && path.extname(v).toLowerCase() !== ".db")) throw new Error("Staged database paths must use .db");
  const paths = [wikiDbPath,chatDbPath,codegraphDbPath,researcherConfigDbPath,statsDbPath,candidateDbPath,
    wikiDbNewPath,codegraphDbNewPath,path.join(runtimePath,"codegraph.next.db"),path.join(runtimePath,"codegraph.prev.db"),path.join(runtimePath,"wiki.db.next"),path.join(runtimePath,"wiki.db.prev")].filter(Boolean).map(v=>process.platform==="win32"?v.toLowerCase():v);
  if (new Set(paths).size !== paths.length) throw new Error("Database paths must not alias one another");
  const artifactsPath = runtimeChild("RESEARCHER_ARTIFACTS_PATH", "artifacts");
  const chromaDataPath = readPath("CHROMA_DATA_PATH", path.join(dataPath, "chroma", "data"));
  if (!inside(path.join(dataPath, "chroma"), chromaDataPath) || chromaDataPath === path.join(dataPath, "chroma")) throw new Error("CHROMA_DATA_PATH must be a runtime subdirectory of db/chroma");
  return Object.freeze({projectRoot,dataPath,researcherDataPath,wikiDbPath,baseWikiDbPath,chatDbPath,codegraphDbPath,
    researcherConfigDbPath,statsDbPath,runtimePath,sourcePath,codePath,candidateDbPath,wikiDbNewPath,codegraphDbNewPath,
    artifactsPath,chromaDataPath,sessionsPath:path.join(runtimePath,"sessions"),
    heartbeatFilePath:path.join(runtimePath,"heartbeat.json"),metadataFilePath:path.join(runtimePath,"metadata.json"),
    cycleArtifactPath:path.join(artifactsPath,"cycle"),
    codegraphNextDbPath:path.join(runtimePath,"codegraph.next.db"),codegraphPrevDbPath:path.join(runtimePath,"codegraph.prev.db")});
}
function assertDatabaseBaseline(layout) {
  for (const key of ["wikiDbPath","chatDbPath","codegraphDbPath","researcherConfigDbPath","statsDbPath"]) {
    const filename = layout[key];
    const stat = fs.lstatSync(filename);
    if (!stat.isFile() || stat.isSymbolicLink()) throw new Error(key + ": regular local database file required");
  }
}
module.exports = {PROJECT_ROOT,inside,resolveInside,readBoolean,readInt,envText,createProjectLayout,assertDatabaseBaseline};
