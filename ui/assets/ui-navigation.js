"use strict";
// One disclosure controller for every authenticated page and chat actions.
(()=>{
 const popups=[...document.querySelectorAll("[data-project-popup]")].map(wrap=>({wrap,toggle:wrap.querySelector("[data-popup-toggle]"),content:wrap.querySelector("[data-popup-content]")}));
 const open=p=>p.content.classList.contains("is-open");
 function set(p,value,restore=false){p.content.classList.toggle("is-open",value);p.toggle.setAttribute("aria-expanded",String(value));if(!value&&restore)p.toggle.focus();}
 function closeAll(except=null,restore=false){for(const p of popups)if(p!==except&&open(p))set(p,false,restore);}
 for(const p of popups){
  p.toggle.addEventListener("click",()=>{const value=!open(p);closeAll(p);set(p,value);});
  p.content.addEventListener("click",e=>{if(e.target.closest("a,button"))set(p,false);});
  p.wrap.addEventListener("focusout",e=>{if(open(p)&&e.relatedTarget&&!p.wrap.contains(e.relatedTarget))set(p,false);});
 }
 document.addEventListener("click",e=>{for(const p of popups)if(open(p)&&!p.wrap.contains(e.target))set(p,false);});
 document.addEventListener("keydown",e=>{if(e.key!=="Escape"||e.defaultPrevented)return;const p=popups.find(open);if(p){e.preventDefault();set(p,false,true);}},true);
 const dialog=document.getElementById("aboutDialog"),about=document.getElementById("aboutNav");
 let returnFocus=null;
 if(dialog&&about){const show=async e=>{e.preventDefault();closeAll();returnFocus=document.getElementById("appHeaderGear");await customElements.whenDefined("sl-dialog");dialog.show();};about.addEventListener("click",show);}
 // About footer/return focus is also shared by local settings pages. The chat shell
 // retains its existing sidebar About handler, but the global gear is always canonical.
 if(dialog){document.getElementById("closeAboutFooter")?.addEventListener("click",()=>dialog.hide());dialog.addEventListener("sl-after-hide",()=>{if(returnFocus){returnFocus.focus();returnFocus=null;}});}
 window.ProjectNavigation=Object.freeze({close:()=>closeAll()});
})();
