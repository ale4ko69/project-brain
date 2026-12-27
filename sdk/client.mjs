/* Browser-compatible client; no implicit endpoint, credentials, retries or cookies. */
const MAX_RESPONSE = 524288;
const FAILURE = "Project Brain request failed.";
export class ProjectBrainError extends Error {
  constructor(status = 0, code = "unavailable") { super(FAILURE); this.name = "ProjectBrainError"; this.status = status; this.code = code; }
}
export function createProjectBrainClient({ endpoint, getCredential, fetchImpl = globalThis.fetch, allowInsecureLoopback = false } = {}) {
  if (typeof endpoint !== "string" || typeof getCredential !== "function" || typeof fetchImpl !== "function") throw new TypeError("Explicit endpoint and credential supplier required");
  const base = new URL(endpoint);
  if (base.username || base.password || base.search || base.hash || base.pathname !== "/api/knowledge/v1" || !(base.protocol === "https:" || (allowInsecureLoopback === true && base.protocol === "http:" && ["127.0.0.1", "[::1]"].includes(base.hostname)))) throw new TypeError("Use the exact HTTPS knowledge API endpoint (explicit loopback HTTP only for local tests)");
  const origin = base.origin;
  async function call(operation, input, { signal } = {}) {
    if (signal?.aborted) throw new ProjectBrainError(0, "cancelled");
    let token;
    try { token = await getCredential({ signal }); } catch { throw new ProjectBrainError(0, "unauthorized"); }
    if (typeof token !== "string" || token.length > 4089 || !/^[A-Za-z0-9._~+/\-]+=*$/.test(token)) throw new ProjectBrainError(0, "unauthorized");
    let response;
    try {
      response = await fetchImpl(`${origin}/api/knowledge/v1/${operation}`, { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` }, body: JSON.stringify(input), signal, redirect: "error", credentials: "omit", cache: "no-store", referrerPolicy: "no-referrer" });
      if (!/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(response.headers.get("content-type") ?? "") || !response.body) throw new ProjectBrainError(response.status);
      const reader = response.body.getReader(); const decoder = new TextDecoder("utf-8", { fatal: true }); let size = 0, text = "";
      try { while (true) { const {done, value} = await reader.read(); if (done) break; size += value.byteLength; if (size > MAX_RESPONSE) throw new ProjectBrainError(response.status); text += decoder.decode(value, { stream: true }); } text += decoder.decode(); }
      finally { try { await reader.cancel(); } catch {} reader.releaseLock(); }
      const envelope = JSON.parse(text);
      if (!response.ok || envelope?.ok !== true || !envelope.result || typeof envelope.result !== "object" || Array.isArray(envelope.result)) throw new ProjectBrainError(response.status, ({401:"unauthorized",403:"unavailable",400:"invalid_request",413:"request_too_large",415:"unsupported_media_type"})[response.status] ?? "unavailable");
      return envelope.result;
    } catch (e) { if (e instanceof ProjectBrainError) throw e; throw new ProjectBrainError(response?.status ?? 0, signal?.aborted ? "cancelled" : "unavailable"); }
  }
  return Object.freeze({ capabilities: options => call("capabilities", {}, options), search: (input, options) => call("search", input, options), page: (input, options) => call("page", input, options) });
}
