/* Original project Shoelace components, loaded only from vetted local modules. */
import { setBasePath } from "/preview-assets/shoelace/utilities/base-path.js";
setBasePath("/preview-assets/shoelace");
import "/preview-assets/shoelace/components/select/select.js";
import "/preview-assets/shoelace/components/option/option.js";
import "/preview-assets/shoelace/components/input/input.js";
import "/preview-assets/shoelace/components/textarea/textarea.js";
import "/preview-assets/shoelace/components/button/button.js";
import "/preview-assets/shoelace/components/dialog/dialog.js";
import "/preview-assets/shoelace/components/icon/icon.js";
import "/preview-assets/shoelace/components/tooltip/tooltip.js";
import "/preview-assets/shoelace/components/checkbox/checkbox.js";
// Only the existing local settings navigation is moved; page actions and auth stay unchanged.
{
 const layout=document.querySelector(".local-settings-layout");
 if(layout){
  const sidebar=layout.querySelector(".db-sidebar"),main=layout.querySelector(".local-settings-main"),view=matchMedia("(max-width: 760px)");
  if(sidebar&&main){
   sidebar.id="localSettingsSidebar";
   const toggle=document.createElement("button"),backdrop=document.createElement("button");
   toggle.type=backdrop.type="button";toggle.className="db-collapse-btn local-settings-toggle";toggle.setAttribute("aria-controls",sidebar.id);toggle.hidden=true;
   const glyph=document.createElementNS("http://www.w3.org/2000/svg","svg");glyph.setAttribute("viewBox","0 0 24 24");glyph.setAttribute("class","db-ico");glyph.setAttribute("aria-hidden","true");toggle.append(glyph);
   backdrop.className="mobile-sidebar-backdrop";backdrop.setAttribute("aria-label","Close navigation");backdrop.tabIndex=-1;backdrop.hidden=true;layout.append(backdrop,toggle);
   function setDrawer(open,focus=true){
    const mobile=view.matches;open=mobile&&open;layout.classList.toggle("mobile-drawer-open",open);sidebar.inert=mobile&&!open;main.inert=open;backdrop.hidden=!open;toggle.hidden=!mobile;
    if(mobile)sidebar.setAttribute("aria-hidden",String(!open));else sidebar.removeAttribute("aria-hidden");
    const label=open?"Close navigation":"Open navigation";toggle.setAttribute("aria-expanded",String(open));toggle.setAttribute("aria-label",label);toggle.title=label;
    glyph.replaceChildren();if(open){const p=document.createElementNS(glyph.namespaceURI,"path");p.setAttribute("d","m15 18-6-6 6-6");glyph.append(p);}else for(const [x,y,w,h] of [[3,3,7,9],[14,3,7,5],[14,12,7,9],[3,16,7,5]]){const r=document.createElementNS(glyph.namespaceURI,"rect");for(const [k,v] of Object.entries({x,y,width:w,height:h,rx:1}))r.setAttribute(k,String(v));glyph.append(r);}
    if(mobile&&focus)toggle.focus();
   }
   toggle.addEventListener("click",()=>setDrawer(!layout.classList.contains("mobile-drawer-open")));backdrop.addEventListener("click",()=>setDrawer(false));
   view.addEventListener("change",()=>setDrawer(false,false));setDrawer(false,false);
   document.addEventListener("keydown",e=>{if(e.key==="Escape"&&!e.defaultPrevented&&layout.classList.contains("mobile-drawer-open")&&!document.querySelector("sl-dialog[open]")){e.preventDefault();setDrawer(false);}});
   const about=document.getElementById("aboutDialog");let returnFocus=null;
   for(const link of sidebar.querySelectorAll('a[href="/about"]'))link.addEventListener("click",e=>{if(!about)return;e.preventDefault();returnFocus=view.matches?toggle:link;setDrawer(false,false);about.show();});
   document.getElementById("closeAboutFooter")?.addEventListener("click",()=>about?.hide());
   about?.addEventListener("sl-after-hide",()=>returnFocus?.focus());
   for(const link of sidebar.querySelectorAll('a[href^="#"]'))link.addEventListener("click",()=>{if(view.matches)setDrawer(false);});
  }
 }
}
