"use strict";

// An explicit, deny-by-default source scope for future retrieval integration.
// Inputs must come from authenticated server-side policy storage, never the client.
// No cached decisions are stored here; callers must build a fresh scope before retrieval.
const TEAM_KEY=/^[a-z][a-z0-9_-]{0,63}$/;
const SOURCE_SLUG=/^[a-z0-9][a-z0-9-]{0,63}$/;
function validKeys(values) {
  if(!Array.isArray(values)||values.some(v=>typeof v!=="string"||!TEAM_KEY.test(v)))throw new Error("Invalid group keys");
  return new Set(values);
}
function canonicalSourcePath(value) {
  if(typeof value!=="string"||!value||value.includes("\\")||value.includes("\0")||value.startsWith("/"))return null;
  const parts=value.split("/");
  if(parts.length<2||!SOURCE_SLUG.test(parts[0])||parts.some(part=>!part||part==="."||part===".."||part.includes(":")))return null;
  return parts[0];
}
function parseRowTeams(tags) {
  if(tags==null||tags==="")return [];
  if(typeof tags!=="string"||!tags.startsWith(",")||!tags.endsWith(","))return null;
  const keys=tags.slice(1,-1).split(",");
  return keys.every(k=>TEAM_KEY.test(k))?keys:null;
}
function createSourceAccessPolicy({principalId,teamKeys,sources}={}) {
  if(typeof principalId!=="string"||!principalId.trim()||!Array.isArray(sources))throw new Error("Authenticated principal and current source assignments required");
  const teamSet=validKeys(teamKeys);
  const permitted=new Set();
  for(const src of sources) {
    if(!src||typeof src.slug!=="string"||!SOURCE_SLUG.test(src.slug))throw new Error("Invalid source record");
    const groups=validKeys(src.teamKeys);
    if(src.enabled!==true)continue;
    if([...groups].some(g=>teamSet.has(g)))permitted.add(src.slug);
  }
  function canReadPath(value) {
    const slug=canonicalSourcePath(value);
    return slug!==null&&permitted.has(slug);
  }
  function canReadWikiRow(row) {
    if(!row||!canReadPath(row.path))return false;
    const tags=parseRowTeams(row.teams);
    if(tags===null)return false;
    return tags.length===0||tags.some(g=>teamSet.has(g));
  }
  function canReadGraphNode(node) {
    return Boolean(node&&canReadPath(node.file_path));
  }
  function canReadGraphEdge(edge,nodesById) {
    if(!edge||!(nodesById instanceof Map))return false;
    return canReadGraphNode(nodesById.get(edge.source))&&canReadGraphNode(nodesById.get(edge.target));
  }
  return Object.freeze({principalId,permittedSourceSlugs:Object.freeze([...permitted].sort()),canReadPath,canReadWikiRow,canReadGraphNode,canReadGraphEdge});
}
module.exports={createSourceAccessPolicy,canonicalSourcePath,parseRowTeams};
