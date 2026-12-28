"use strict";
const fs=require("node:fs"),path=require("node:path");
const loginHtml=fs.readFileSync(path.join(__dirname,"ui-login.html"),"utf8");
const loginScript=fs.readFileSync(path.join(__dirname,"ui-login.js"),"utf8");
const setupHtml=fs.readFileSync(path.join(__dirname,"ui-password-setup.html"),"utf8");
const setupScript=fs.readFileSync(path.join(__dirname,"ui-password-setup.js"),"utf8");
function renderChat(html,sourceSlug,vectorMode,sourceKind="git"){
 const localHelp='<p>Explore the indexed '+(sourceKind==="local-folder"?"approved local documentation folder snapshot":"local Git snapshot")+'. Only full-text and code-relationship retrieval are enabled by default. '+(vectorMode==="semantic-bge"?"Semantic retrieval uses a dedicated local BGE model and Chroma alongside full-text and CodeGraph.":vectorMode==="lexical-chroma"?"Chroma uses lexical hashed vectors, not semantic embeddings.":"Vector search is disabled.")+' For password-owner sessions, choose an approved repository or project group with the Project / source selector. Individual sources retain their own history and index mode; an active project group has separate history bound to its exact approved member snapshots and uses retrieval only. Knowledge retrieval is the default. If Chat is configured in Project Settings, select AI answer explicitly to generate one complete grounded response using the configured provider and token budget. Select a citation to inspect the indexed snapshot.</p>';
 const hints=["Where is the project architecture documented?","Which files define the main modules?","Where are the installation instructions?","Find import relationships between modules.","Show the project request workflow as a Mermaid diagram (select AI answer first)."];
 return html.replace("<body>",'<body data-workspace="local">')
 .replace("Project knowledge &amp; code","Local source: "+sourceSlug)
 .replace('<div class="chat-mode-picker sidebar-mode-picker">','<div id="localSourcePickerWrap" class="chat-mode-picker sidebar-mode-picker local-source-picker" hidden><sl-tooltip content="Choose an approved repository or project group and its exact snapshot. Switching does not send a question." hoist><span class="chat-mode-label">Project / source</span></sl-tooltip><sl-select id="localSourcePicker" size="small" hoist aria-label="Project or source" placeholder="Choose approved source" disabled></sl-select><div id="localSourceRef" class="chat-mode-note" aria-live="polite"></div></div><sl-tooltip content="Project / source" hoist><button type="button" id="collapsedSourceButton" class="db-btn collapsed-mode-button" aria-label="Expand sidebar to choose project or source" hidden><svg class="db-ico" aria-hidden="true"><use href="#i-layout-dashboard"></use></svg></button></sl-tooltip><div class="chat-mode-picker sidebar-mode-picker">')
 .replace('Try: "How does release pinning work?" or "What is the architecture of AI Agent Fabric?"','Try: "Where is the project architecture documented?"')
 .replace(/(<div id="quickHintsMenu" class="quick-hints-menu">).*?(<\/div>)/s,(_,start,end)=>start+hints.map(q=>'<button type="button" class="quick-hint-item">'+q+'</button>').join("")+end)
 .replace(/(<div class="demo-help-body"[^>]*>).*?(<\/div><sl-button slot="footer" id="closeHelpFooter")/s,(_,start,end)=>start+localHelp+end);
}
module.exports={loginHtml,loginScript,setupHtml,setupScript,renderChat};
