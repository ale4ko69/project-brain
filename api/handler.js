"use strict";

const { createKnowledgeTools } = require("../mcp/knowledge-tools");
const PREFIX = "/api/knowledge/v1";
const MAX_BODY = 16384;
const OPERATIONS = Object.freeze(["capabilities", "search", "page"]);
const LABEL = /^[^\x00-\x1f\x7f]+$/u;
const BEARER = /^Bearer ([A-Za-z0-9._~+/\-]+=*)$/i;
const FAILURE = "Indexed knowledge is unavailable or not authorized.";
function verified(identity) {
  return identity?.verified === true && typeof identity.subject === "string" && identity.subject.length <= 256 && LABEL.test(identity.subject) &&
    typeof identity.clientId === "string" && identity.clientId.length <= 128 && LABEL.test(identity.clientId);
}
function body(req, signal) {
  return new Promise((resolve, reject) => {
    const chunks = []; let size = 0;
    const fail = () => { cleanup(); req.resume(); reject(Error("Invalid request")); };
    const chunk = data => { size += data.length; if (size > MAX_BODY) return fail(); chunks.push(data); };
    const end = () => { cleanup(); try { resolve(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks)))); } catch { reject(Error("Invalid request")); } };
    const cleanup = () => { req.off("data", chunk); req.off("end", end); req.off("error", fail); req.off("aborted", fail); signal.removeEventListener("abort", fail); };
    req.on("data", chunk); req.once("end", end); req.once("error", fail); req.once("aborted", fail); signal.addEventListener("abort", fail, { once: true });
    if (signal.aborted) fail();
  });
}
function send(res, status, payload) {
  if (res.destroyed || res.writableEnded) return;
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
  res.end(JSON.stringify(payload));
}
function error(res, status, code, message) { send(res, status, { ok: false, error: { code, message } }); }

/** Mount only on a host that can verify bearer credentials and enforce whole-source current ACLs.
 * Retrospective checks are performed inside the same knowledge boundary used by MCP.
 * authenticate(token, {signal}) must validate audience, expiry, revocation, and client scope;
 * it is intentionally injected, not a token issuer or a replacement for existing auth.
 */
function createKnowledgeHttpHandler({ knowledge, authenticate, authorizeSource, timeoutMs = 15000 } = {}) {
  if (typeof authenticate !== "function" || !Number.isSafeInteger(timeoutMs) || timeoutMs < 100 || timeoutMs > 60000) throw Error("Trusted authentication and bounded timeout required");
  const resolveIdentity = async (extra) => {
    const identity = await authenticate(extra.token, { signal: extra.signal });
    if (!verified(identity) || extra.signal.aborted) return null;
    const principal = { subject: identity.subject, clientId: identity.clientId, role: identity.role };
    if (extra.principal && (extra.principal.subject !== principal.subject || extra.principal.clientId !== principal.clientId || extra.principal.role !== principal.role)) return null;
    extra.principal ??= principal;
    return identity;
  };
  const tools = createKnowledgeTools({ knowledge, resolveIdentity, authorizeSource });
  return async function handler(req, res) {
    const operation = OPERATIONS.find(name => req.url === `${PREFIX}/${name}`);
    if (!operation) { req.resume(); return error(res, 404, "not_found", "Unknown knowledge operation."); }
    if (req.method !== "POST") { req.resume(); res.setHeader("Allow", "POST"); return error(res, 405, "method_not_allowed", "Use POST."); }
    if (!/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(req.headers["content-type"] ?? "") || (req.headers["content-encoding"] && req.headers["content-encoding"] !== "identity")) { req.resume(); return error(res, 415, "unsupported_media_type", "Use UTF-8 JSON."); }
    const length = req.headers["content-length"];
    if (length !== undefined && (!/^\d+$/.test(length) || Number(length) > MAX_BODY)) { req.resume(); return error(res, 413, "request_too_large", "Request exceeds maximum size."); }
    const auth = req.headers.authorization;
    const match = typeof auth === "string" && auth.length <= 4096 && BEARER.exec(auth);
    if (!match || req.rawHeaders.filter((h, i) => i % 2 === 0 && h.toLowerCase() === "authorization").length !== 1) { req.resume(); return error(res, 401, "unauthorized", FAILURE); }
    const controller = new AbortController();
    const abort = () => controller.abort();
    req.once("aborted", abort); res.once("close", abort);
    const timer = setTimeout(() => { abort(); error(res, 503, "unavailable", FAILURE); }, timeoutMs);
    const extra = { token: match[1], signal: controller.signal };
    try {
      let input;
      try { input = await body(req, extra.signal); } catch { return error(res, 400, "invalid_request", "Invalid or oversized JSON request."); }
      // Reject caller identity or arbitrary metadata by strict schema in the shared tool boundary.
      if (!input || typeof input !== "object" || Array.isArray(input)) return error(res, 400, "invalid_request", "Expected JSON object.");
      try { if (!await resolveIdentity(extra) || extra.signal.aborted) return error(res, 401, "unauthorized", FAILURE); } catch { return error(res, 401, "unauthorized", FAILURE); }
      if (operation === "capabilities") {
        if (Object.keys(input).length) return error(res, 400, "invalid_request", "Expected empty object.");
        return send(res, 200, { ok: true, result: { version: "1", readOnly: true, operations: ["search", "page"] } });
      }
      const result = await (operation === "search" ? tools.wikiSearch(input, extra) : tools.wikiPage(input, extra));
      if (extra.signal.aborted || result?.isError || !result?.structuredContent) return error(res, 403, "unavailable", FAILURE);
      return send(res, 200, { ok: true, result: result.structuredContent });
    } catch { return error(res, 503, "unavailable", FAILURE); }
    finally { clearTimeout(timer); req.off("aborted", abort); res.off("close", abort); }
  };
}
module.exports = { createKnowledgeHttpHandler, PREFIX };
