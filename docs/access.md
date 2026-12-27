# Authentication and permissions

A configurable authentication service authenticates identity; Project Brain authorizes local access. The demonstration uses verified email OTP sessions and administrator-managed invitations, limited duration and daily request allowance. The provider is configured at deployment time. App administrator and invited viewer privileges are separate from the identity service. Verified email, role, sources and quotas are display-only profile facts; answer preferences do not grant access.

Guests may see their own profile and chat, permitted public sources, and selected read-only demonstration statistics. Administrative invitation records, notification bodies, user lists, private sources and secrets are never included in guest projections. Session expiry and invitation revocation are checked before protected actions. GitHub login, external API tokens and MCP are not enabled in the current demonstration.

A future MCP deployment must use configurable auth base URL, client identifier, path prefix and client header, with separate local authorization and permissions. Actual URLs and credentials belong only in private deployment configuration and must not be committed.

The System Instructions setting stores an individual preference only under the verified subject, separate from profile access grants; no shared browser localStorage is used. Saving or clearing a preference does not invoke a model.

## Standalone local-owner foundation (not yet a standalone installer)

The shared local-owner adapter is independent of the hosted authentication service.
The trusted local installer/operator must explicitly initialize a new owner in an existing
canonical, owner-only POSIX runtime directory outside the source checkout. Initialization
generates a 256-bit random access key, returns it only once to its caller, and persists a
stable owner UUID, credential generation and key hash in a private file. It never creates
a default account, replaces an existing owner, prints a key or opens a web registration endpoint.
The eventual installer must deliver that key privately (not via URL, command-line argument,
logs or committed config). An explicit local operator rotation retains the owner UUID and
revokes sessions issued under the previous credential generation. A restart also invalidates
all in-memory sessions. Corrupt/missing or non-private owner state is denied, not auto-recreated.
Windows private ACL bootstrap is not implemented in this slice.

The local adapter's HTTP contract is POST /auth/local/login with application/json containing
only accessKey; /auth/status reports local-owner-key; existing /auth/session and /auth/logout
and authenticated profile/history routes use the same verified owner and CSRF lifecycle.
The session cookie is HttpOnly and SameSite=Strict and has a distinct per-port name; unlike the
hosted HTTPS cookie it is usable over HTTP only in direct loopback mode. The local contract
checks actual socket addresses and port, exact Host and POST Origin, rejects forwarded and
cross/same-site requests, and has bounded attempts and sessions. It is intended for a trusted
local computer only; HTTP loopback cookies are host-scoped (not a defense against malicious
software or other services on the same machine). Never expose this local listener through a
proxy/tunnel, bind a public interface, or reuse its cookie for hosted deployment. Remote/team
access requires a separately designed HTTPS authentication mode.

This is a tested credential and HTTP-session foundation. The standalone entry point, private
key delivery, local login UI, generic source registration/authorization and installer still
need integration. The hosted demo remains on its existing verified email-OTP flow and does
not expose the local key route.
