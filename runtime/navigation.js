"use strict";
// Canonical authenticated route registry. Never derive privileges from client state.
const MARKER="<!-- project-navigation -->";
const ICONS=Object.freeze({
 "settings": "<path d=\"M9.671 4.136a2.34 2.34 0 0 1 4.659 0 2.34 2.34 0 0 0 3.319 1.915 2.34 2.34 0 0 1 2.33 4.033 2.34 2.34 0 0 0 0 3.831 2.34 2.34 0 0 1-2.33 4.033 2.34 2.34 0 0 0-3.319 1.915 2.34 2.34 0 0 1-4.659 0 2.34 2.34 0 0 0-3.32-1.915 2.34 2.34 0 0 1-2.33-4.033 2.34 2.34 0 0 0 0-3.831A2.34 2.34 0 0 1 6.35 6.051a2.34 2.34 0 0 0 3.319-1.915M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6\" />",
 "messages-square": "<path d=\"M14 9a2 2 0 0 1-2 2H6l-4 4V4a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2z\" /><path d=\"M18 9h2a2 2 0 0 1 2 2v11l-4-4h-6a2 2 0 0 1-2-2v-1\" />",
 "layout-dashboard": "<rect width=\"7\" height=\"9\" x=\"3\" y=\"3\" rx=\"1\" /><rect width=\"7\" height=\"5\" x=\"14\" y=\"3\" rx=\"1\" /><rect width=\"7\" height=\"9\" x=\"14\" y=\"12\" rx=\"1\" /><rect width=\"7\" height=\"5\" x=\"3\" y=\"16\" rx=\"1\" />",
 "database": "<ellipse cx=\"12\" cy=\"5\" rx=\"9\" ry=\"3\" /><path d=\"M3 5V19A9 3 0 0 0 21 19V5M3 12A9 3 0 0 0 21 12\" />",
 "users": "<path d=\"M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2M16 3.128a4 4 0 0 1 0 7.744M22 21v-2a4 4 0 0 0-3-3.87M9 3a4 4 0 1 1 0 8 4 4 0 0 1 0-8\" />",
 "wrench": "<path d=\"M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a2 2 0 0 0 1.4 0l3.106-3.105c.32-.322.863-.22.983.218a6 6 0 0 1-8.259 7.057l-7.91 7.91a1 1 0 0 1-2.999-3l7.91-7.91a6 6 0 0 1 7.057-8.259c.438.12.54.662.219.984z\" />",
 "microscope": "<path d=\"M6 18h8\" /><path d=\"M3 22h18\" /><path d=\"M14 22a7 7 0 1 0 0-14h-1\" /><path d=\"M9 14h2\" /><path d=\"M9 12a2 2 0 0 1-2-2V6h6v4a2 2 0 0 1-2 2Z\" /><path d=\"M12 6V3a1 1 0 0 0-1-1H9a1 1 0 0 0-1 1v3\" />",
 "chart-line": "<path d=\"M3 3v16a2 2 0 0 0 2 2h16\" /><path d=\"m19 9-5 5-4-4-3 3\" />",
 "file-text": "<path d=\"M6 22a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h8a2.4 2.4 0 0 1 1.704.706l3.588 3.588A2.4 2.4 0 0 1 20 8v12a2 2 0 0 1-2 2zM14 2v5a1 1 0 0 0 1 1h5M10 9H8M16 13H8M16 17H8\" />",
 "info": "<circle cx=\"12\" cy=\"12\" r=\"10\" /><path d=\"M12 16v-4M12 8h.01\" />",
 "download": "<path d=\"M12 15V3M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4M7 10l5 5 5-5\" />",
 "upload": "<path d=\"M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4\" /><path d=\"M17 8l-5-5-5 5\" /><path d=\"M12 3v12\" />",
 "trash-2": "<path d=\"M3 6h18\" /><path d=\"M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6\" /><path d=\"M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2\" /><path d=\"M10 11v6\" /><path d=\"M14 11v6\" />"
});
const link=(id,label,href,icon)=>Object.freeze({id,label,href,icon});
const entries=Object.freeze({
 chat:link("chatNav","Chat","/","messages-square"),dashboard:link("localDashboardNav","Dashboard","/dashboard","layout-dashboard"),
 sources:link("localSourcesNav","Sources","/sources","database"),settings:link("localSettingsNav","Project Settings","/settings","settings"),
 researcher:link("localResearcherNav","Researcher Settings","/researcher","microscope"),stats:link("projectResearcherStatsNav","Researcher Stats","/researcher-stats","chart-line"),
 invitations:link("adminNav","Invitations","/admin","users"),teams:link("localTeamsNav","Teams","/teams","users"),users:link("localUsersNav","Users","/users","users"),
 integrations:link("localIntegrationsNav","Integrations","/integrations","wrench"),instructions:link("systemInstructionsNav","System Instructions","/#instructions","file-text"),
 help:link("helpNav","Help","/#help","info"),about:link("aboutNav","About","/about","info")
});
function navigationEntries({kind,observability=false}={}){
 const tail=[entries.instructions,entries.help,entries.about];
 if(kind==="local-owner")return [entries.chat,entries.dashboard,entries.sources,entries.settings,entries.researcher,entries.teams,entries.users,entries.integrations,...tail];
 if(kind==="local-otp")return [entries.chat,...tail];
 if(kind==="hosted-admin"||kind==="hosted-guest")return [entries.chat,...(observability===true?[entries.dashboard,entries.researcher,entries.stats]:[]),...(kind==="hosted-admin"?[entries.invitations]:[]),...tail];
 return [];
}
const icon=name=>'<svg class="app-header-icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false">'+ICONS[name]+'</svg>';
const popup=(id,buttonId,menuId,label,symbol,contents)=>'<div class="app-header-menu-wrap" id="'+id+'" data-project-popup><button type="button" id="'+buttonId+'" class="app-header-icon-btn" title="'+label+'" aria-label="'+label+'" aria-expanded="false" aria-controls="'+menuId+'" data-popup-toggle>'+icon(symbol)+'</button><ul class="app-header-menu" id="'+menuId+'" aria-label="'+label+'" data-popup-content>'+contents+'</ul></div>';
const actions=[
 ["chatSelectTurns","Select conversation turns","trash-2"], ["chatDownloadMarkdown","Download current chat (Markdown)","download"], ["chatDownloadJson","Download current chat (JSON)","download"], ["chatImportTranscript","Import chat","upload"]
];
function renderNavigation(context){
 const links=navigationEntries(context);if(!links.length)return "";
 const route=context.route==="/preview"?"/":context.route;
 const rows=links.map(({id,label,href,icon:svg})=>'<li><a id="'+id+'" href="'+href+'"'+(route===href?' aria-current="page" class="is-active"':'')+'>'+icon(svg)+'<span>'+label+'</span></a></li>').join("");
 const chatActions=route==="/"?popup("chatActionsWrap","chatActionsButton","chatActionsMenu","Chat actions","file-text",actions.map(([id,label,svg])=>'<li><button id="'+id+'" type="button">'+icon(svg)+'<span>'+label+'</span></button></li>').join("")):"";
 return '<div class="app-header-actions" data-project-navigation>'+chatActions+popup("adminGearWrap","appHeaderGear","adminMenu","Settings","settings",rows)+'</div>';
}
module.exports={MARKER,navigationEntries,renderNavigation};
