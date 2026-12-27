import { createProjectBrainClient } from './sdk/client.mjs';
const SAFE_TOKEN = /^[A-Za-z0-9._~+/\-]+=*$/;
const SOURCE = /^[a-z0-9][a-z0-9-]{0,63}$/;
const REVISION = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const CONTROL = /[\x00-\x1f\x7f]/u;
const generic = () => new Error('Project Brain is unavailable or access was denied.');
export function createConnection({endpoint,credential,permissions,allowInsecureLoopback=false,fetchImpl,timeoutMs=15000}={}) {
  if (typeof credential !== 'string' || !SAFE_TOKEN.test(credential) || credential.length > 4089 || typeof permissions?.request !== 'function' || typeof permissions?.contains !== 'function' || typeof permissions?.remove !== 'function' || !Number.isSafeInteger(timeoutMs) || timeoutMs < 100 || timeoutMs > 60000) throw generic();
  const url = new URL(endpoint);
  if (url.hostname.includes('*') || (url.protocol !== 'https:' && !(allowInsecureLoopback === true && url.protocol === 'http:' && url.hostname === '127.0.0.1'))) throw generic();
  const request = {origins:[`${url.protocol}//${url.hostname}/*`]};
  let token = credential, connected=false, connecting=false, closed=false, active=null, citations=new Map();
  credential=undefined;
  const client = createProjectBrainClient({endpoint,getCredential:async()=>token,fetchImpl,allowInsecureLoopback});
  function response(result) { if (closed || !token || JSON.stringify(result).includes(token)) throw generic(); return result; }
  async function operation(fn) {
    if (closed || active) throw generic();
    const controller = new AbortController(); active=controller;
    const timer = setTimeout(()=>controller.abort(),timeoutMs);
    try {
      if (!await permissions.contains(request) || controller.signal.aborted || closed) throw generic();
      const result = response(await fn(controller.signal));
      if (controller.signal.aborted || !await permissions.contains(request) || closed) throw generic();
      return result;
    } catch { throw generic(); }
    finally { clearTimeout(timer); if (active===controller) active=null; }
  }
  function exactCitation(c, source, revision) { return c && typeof c.path === 'string' && c.path.length <= 512 && c.path.startsWith(`${source}/`) && !CONTROL.test(c.path) && !c.path.includes('\\') && c.path.split('/').every(p=>p&&p!=='.'&&p!=='..'&&!p.includes(':')) && c.revision===revision && typeof c.title==='string' && typeof c.excerpt==='string'; }
  return Object.freeze({
    async connect() {
      if (connected || connecting || closed || active) throw generic();
      connecting=true;
      // Must be initiated directly from the user's explicit Connect click.
      let granted=false;
      try {
        granted=await permissions.request(request);
        if (!granted || closed) throw generic();
        const result=await operation(signal=>client.capabilities({signal}));
        if (result.version!=='1' || result.readOnly!==true || !Array.isArray(result.operations) || !result.operations.includes('search') || !result.operations.includes('page')) throw generic();
        connected=true; return result;
      } catch { token=undefined; closed=true; if (granted) { try { await permissions.remove(request); } catch {} } throw generic(); } finally { connecting=false; }
    },
    async search(source,query) {
      if (!connected || typeof source!=='string' || !SOURCE.test(source) || typeof query!=='string' || query.trim().length<2 || query.length>1000 || CONTROL.test(query)) throw generic();
      citations.clear();
      const result=await operation(signal=>client.search({source,query,limit:8},{signal}));
      if (result.source!==source || typeof result.revision!=='string' || !REVISION.test(result.revision) || !Array.isArray(result.matches) || result.matches.length>8 || !result.matches.every(c=>exactCitation(c,source,result.revision))) throw generic();
      for (const c of result.matches) citations.set(c.path,{source,path:c.path,revision:result.revision});
      return result;
    },
    async page(path) {
      if (!connected || !citations.has(path)) throw generic();
      const expected=citations.get(path);
      const result=await operation(signal=>client.page(expected,{signal}));
      if (result.source!==expected.source || result.path!==expected.path || result.revision!==expected.revision || typeof result.text!=='string') throw generic();
      return result;
    },
    async disconnect() { closed=true; connected=false; token=undefined; citations.clear(); active?.abort(); try { return await permissions.remove(request); } catch { return false; } }
  });
}
