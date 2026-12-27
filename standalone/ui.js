"use strict";
const fs=require("node:fs"),path=require("node:path");
const loginHtml=fs.readFileSync(path.join(__dirname,"ui-login.html"),"utf8");
const loginScript=fs.readFileSync(path.join(__dirname,"ui-login.js"),"utf8");
const setupHtml=fs.readFileSync(path.join(__dirname,"ui-password-setup.html"),"utf8");
const setupScript=fs.readFileSync(path.join(__dirname,"ui-password-setup.js"),"utf8");
function renderChat(html,sourceSlug,vectorMode,sourceKind="git"){
 const localHelp='<p>Explore the indexed '+(sourceKind==="local-folder"?"approved local documentation folder snapshot":"local Git snapshot")+'. Only full-text and code-relationship retrieval are enabled by default. '+(vectorMode==="semantic-bge"?"Semantic retrieval uses a dedicated local BGE model and Chroma alongside full-text and CodeGraph.":vectorMode==="lexical-chroma"?"Chroma uses lexical hashed vectors, not semantic embeddings.":"Vector search is disabled.")+' Knowledge retrieval is the default. If Chat is configured in Project Settings, select AI answer explicitly to generate one complete grounded response using the configured provider and token budget. Select a citation to inspect the indexed snapshot.</p>';
 const hints=["Where is the project architecture documented?","Which files define the main modules?","Where are the installation instructions?","Find import relationships between modules.","Show the project request workflow as a Mermaid diagram (select AI answer first)."];
 return html.replace("<body>",'<body data-workspace="local">')
 .replace("Project knowledge &amp; code","Local source: "+sourceSlug)
 .replace('<span>Help</span></a></li>','<span>Help</span></a></li><li><a id="localDashboardNav" href="/dashboard"><svg class="app-header-icon db-ico" aria-hidden="true"><use href="#i-layout-dashboard"></use></svg><span>Dashboard</span></a></li><li><a id="localSourcesNav" href="/sources"><svg class="app-header-icon db-ico" aria-hidden="true"><use href="#i-settings"></use></svg><span>Sources</span></a></li><li><a id="localSettingsNav" href="/settings"><svg class="app-header-icon db-ico" aria-hidden="true"><use href="#i-settings"></use></svg><span>Project Settings</span></a></li><li><a id="localIntegrationsNav" href="/integrations"><svg class="app-header-icon db-ico" aria-hidden="true"><use href="#i-settings"></use></svg><span>Integrations</span></a></li><li><a id="localResearcherNav" href="/researcher"><svg class="app-header-icon db-ico" aria-hidden="true"><use href="#i-settings"></use></svg><span>Researcher</span></a></li>')
 .replace('Try: "How does release pinning work?" or "What is the architecture of AI Agent Fabric?"','Try: "Where is the project architecture documented?"')
 .replace(/(<div id="quickHintsMenu" class="quick-hints-menu">).*?(<\/div>)/s,(_,start,end)=>start+hints.map(q=>'<button type="button" class="quick-hint-item">'+q+'</button>').join("")+end)
 .replace(/(<div class="demo-help-body"[^>]*>).*?(<\/div><sl-button slot="footer" id="closeHelpFooter")/s,(_,start,end)=>start+localHelp+end);
}
module.exports={loginHtml,loginScript,setupHtml,setupScript,renderChat};
