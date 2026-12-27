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

## Optional local-owner email OTP transport contract

The local owner must already be initialized. A trusted operator can explicitly
bind or remove the sole mailbox using `configureLocalOwnerEmail({directory, email})`
(pass null to remove it). This operation is not a browser route. It preserves the
owner UUID and recovery-key hash while replacing the credential generation,
revoking earlier sessions and OTP challenges. The address resides in the same
private owner record, not in public config. A key-authenticated session does not
claim that mailbox was verified; an OTP-authenticated session does.

A local runtime can opt in by passing
`createLocalOwnerAuth({directory, origin, mailTransport})`, where the trusted
operator-provided mailTransport implements an asynchronous
`sendCode({to, code, expiresInSeconds})`. Resolve only when the configured mail
transport accepts the message; reject on failure. Only the bound mailbox is
eligible. The transport must not log codes, expose them in URLs, or retain them
beyond the delivery requirement. It must enforce its own network timeout,
verified TLS and secret configuration. No mail provider is selected by default,
and no transport is opened by this library. This contract is exercised by a
fake mail transport in tests, not a real SMTP send.

When configured, /auth/status advertises local-owner-key and email-otp.
POST /auth/start (email), /auth/resend and /auth/verify (code) use a separate
per-port HttpOnly, SameSite=Strict challenge cookie and the same direct-loopback
origin checks. They issue the existing owner-bound CSRF/session on success.
Start returns a uniform pending response, including for unknown mailboxes.
Only one active challenge is retained in RAM, with a 5-minute expiry,
random six-digit code protected by an ephemeral HMAC key, five attempts per
challenge, twenty verification requests per hour, sixty seconds between sends,
and a five-send hourly limit. Resend replaces the code after the cooldown. A repeated start during cooldown
keeps the current usable challenge only for the same mailbox and matching cookie.
Transport failure or timeout fails closed; no retry mail is sent automatically.
Each successful challenge is consumed before issuing a session. Restart drops
all challenge/session memory and process-local rate counters; this is a
single-process loopback foundation, not a multi-worker or internet-facing
admission system. End-to-end installed login, private transport setup, persistent
rate controls for hosted use remain separate work.

Native SMTP and a compatible external Auth Center are different deployments:
the optional native SMTP adapter must be explicitly configured with the operator's
own server, TLS and private credentials and implement the above mail transport
contract. A compatible Auth Center must instead implement the verified existing
identity-provider protocol; a generic SMTP service cannot substitute for it.
The current hosted demonstration continues using its existing Auth Center
adapter, unchanged. Neither a hosted service nor SMTP is required to use the
local recovery-key mode.

## Initial owner setup and password transition

The operator-created random local owner key is a temporary bootstrap credential,
not a default account or a durable password. A legacy key-only record is
accepted without silently replacing credentials. In the existing direct
loopback-only contract, sign in with POST /auth/local/login (accessKey). Then
POST /auth/local/password/setup with only password and the authenticated
bootstrap session cookie and X-AI-Brain-CSRF header. The bootstrap session
must still be valid at the commit. OTP or ordinary password sessions cannot
use this one-time setup route. The setup uses an atomic private-file replacement
and preserves the stable owner UUID and optional configured mailbox. The
temporary key hash is removed entirely; previous sessions and email challenges
are invalidated. The response clears the session cookie and contains only
status: sign-in-required. No password/key/hash is returned or logged.

The durable password uses fixed scrypt N=131072, r=8, p=1, a fresh random
32-byte salt and a 32-byte digest. The private owner record rejects unknown
KDF settings and malformed values; one process-wide KDF operation at a time
prevents unbounded memory queuing. New passwords must contain 15–128 Unicode
code points (maximum 512 UTF-8 bytes, no control characters or malformed
surrogates); space and Unicode are otherwise supported. No default password
is provided. Existing process-local login throttling also bounds password
attempts and changes. Future public/multi-worker deployments require persistent
rate controls and HTTPS, outside this loopback contract.

After transition, /auth/status reports local-owner-password and
passwordSetupRequired: false; POST /auth/local/password/login (password)
returns the existing owner-bound session. POST /auth/local/password/change
requires the currentPassword and password plus the valid session/CSRF, and
re-salts the new password, revokes earlier sessions/challenges, and requires
a fresh login. The browser cannot reset the password without the old
credential. An explicit trusted local operator can call
resetLocalOwnerPassword({directory}) only on a password-initialized owner;
this removes the password and returns a new random temporary key once.
The operator must deliver it privately. It retains the same UUID and any
configured OTP mailbox and revokes existing sessions/challenges. Ordinary
key rotation refuses to silently reset an established password.

A process restart before a password commit leaves the earlier credential valid
and requires a new bootstrap sign-in; a restart after commit permits only
durable sign-in or explicit operator recovery. Atomic rename prevents partial
owner records. A hard process crash leaving the exclusive owner-write lock
behind must be investigated by the local operator with all writers stopped;
the system must not automatically remove a potentially active lock. Do not
repair state by deleting the owner record or creating a second identity.

This contract tests interrupted/replayed transitions, wrong passwords,
concurrency, and real loopback HTTP. If the optional configured OTP transport
is unavailable, existing password sign-in remains available. Broken model
provider capabilities do not gate local owner authentication. A verified
OTP-only setup path that retires the temporary key, actual password/setup UI,
private SMTP adapter configuration and first-run Chat/Researcher settings
or installer remain separate integration work. The hosted authentication
adapter is unchanged and cannot access the local password routes.

## Optional native SMTP adapter for independent owner OTP

The self-hosted SMTP transport is optional, independent of the hosted Auth
Center and disabled by default. It has an isolated exact dependency lock so
an ordinary retrieval/password-only installation need not install it.
To provision the optional SMTP runtime, the installer/operator can run:

```sh
npm ci --prefix shared/smtp-runtime --ignore-scripts
```

This installs the pinned Nodemailer 11.4.1 dependency (zero runtime
dependencies); package-lock integrity is checked by npm. Consult the
[Nodemailer SMTP documentation](https://nodemailer.com/smtp) and
[security advisories](https://github.com/nodemailer/nodemailer/security/advisories)
when upgrading the pin. The package was verified against the npm registry
and audited with zero reported advisories at the time this slice was tested.
No SMTP connection or test message is sent by installation or configuration.

A trusted operator configures their already-initialized local owner mailbox,
then constructs `createLocalOwnerSmtp({settings, ownerEmail, env, credentialDirectory})`.
Only the resulting transport should be passed as mailTransport to the local
owner authentication adapter. A disabled settings record is simply
`{enabled:false}`, which returns null. An example enabled configuration:

```json
{
  "enabled": true,
  "host": "smtp.example.invalid",
  "port": 587,
  "tlsMode": "starttls",
  "sender": "notifications@example.invalid",
  "username": "your-smtp-account",
  "credential": "environment",
  "timeoutMs": 8000
}
```

Replace the example host/sender/username with explicitly authorized details.
Use tlsMode "starttls" for mandatory STARTTLS (commonly port 587), or
"implicit" for TLS from connection start (commonly port 465). A bare DNS
hostname and explicit port are required; no SMTP URLs, arbitrary transport
options, unauthenticated/plain connections, certificate bypass, opportunistic
TLS, proxy, custom CA, or OAuth2 are accepted in this slice. TLS peer and
hostname validation is mandatory, minimum TLS 1.2. SMTP AUTH PLAIN is allowed
only after that TLS connection succeeds. The transport requires a trusted
certificate and a server supporting that authentication contract.

Credential mode "environment" resolves only SMTP_AUTH_PASSWORD from the
operator-provided environment; mode "private-file" resolves only the
canonical owner-only POSIX runtime directory's smtp.credential file
(owner-only regular single-link file, no symlinks). Store credentials outside
the source checkout; never pass a password in command arguments, URLs or
committed settings. Neither inspected configuration nor error responses
contain passwords or OTP codes. The separate Chat/Researcher credentials
are not read. A failed new configuration must leave working password login
and any previously configured sign-in method unchanged.

The transport sends only the generated six-digit code to the exact
operator-bound owner mailbox, using a fixed plain-text message and explicit
single-recipient envelope. There are no attachments, remote file access,
automatic retries or diagnostic mail sends. It accepts only a bounded
1–8 second deadline, requires SMTP acceptance of exactly that recipient, and
aborts the pinned client's active connection at timeout. An acceptance
response is not proof of delivery to the inbox; a late acceptance after
an abort cannot authenticate the owner. The existing local OTP challenge
maintains its independent expiration, resend and attempt limits.

This is a tested optional server-side transport contract, not a deployed SMTP
service or verified real mail account. Tests use mocked accepted delivery,
a synthetic loopback SMTP server refusing TLS, and real local owner
authentication with no external email. The standalone installer/settings UI
must wire the configuration and provide an explicitly authorized live
verification step before making OTP the only durable sign-in method.
Password sign-in remains independent from SMTP. A compatible external Auth
Center is an entirely separate verified identity protocol, not this SMTP
delivery adapter.

### Password-authorized candidate SMTP settings

A trusted local operator must first provision the owner mailbox using the
existing local owner binding operation. This slice deliberately does not
allow a browser session to reassign the owner mailbox, and it never converts
OTP into the only durable sign-in method. A password-authenticated owner
session (not bootstrap or OTP) can manage candidate and active SMTP settings
through the internal `createLocalSmtpSettings(db, options)` API.

Supply the private runtime SQLite database, ownerDirectory, exact direct
loopback origin, accessAuth (a trusted callback returning the current local
auth adapter), and private env/credentialDirectory as previously documented.
The settings service validates the live owner password session and CSRF on
each operation. The following are internal methods, not yet HTTP routes:

- inspect(authInput): returns nonsecret candidate/active configuration,
  current settings version, active revision, and the bound owner mailbox.
- saveCandidate(authInput, {version, settings}): validates an explicitly
  configured candidate and credential reference, stores it with optimistic
  version checks, but never sends mail or replaces active settings.
- startTest(authInput, {version, handle}): explicitly sends the candidate's
  verification code to the fixed bound owner mailbox. It returns a separate
  HttpOnly, SameSite=Strict, per-port test cookie; a UI must deliver the cookie
  as a Set-Cookie header, not expose its handle to JavaScript.
- resendTest(authInput, {version, handle}): explicitly resends that candidate
  through the existing OTP throttling and challenge lifecycle.
- verifyAndActivate(authInput, {version, handle, code}): validates the
  one-use, delivered code, current candidate version, password session,
  owner binding and unchanged configured credential before atomically
  promoting candidate to active in SQLite. It returns a cleared challenge
  cookie and safe settings, not a login session or credential. The UI must
  obtain handle from the test cookie, never from a request-body override.
- discardCandidate(authInput, {version}): deletes only candidate settings.
- disable(authInput, {version}): explicitly disables the active configuration
  without changing password authentication.

Here authInput contains sessionId, csrf and requestOrigin obtained by the
trusted HTTP layer after enforcing the exact loopback socket/Host/Origin
policy, not arbitrary user-provided identity. Test challenges reuse the
normal OTP generation, replay protection, expiry, attempt and resend
controls. They are bound to a candidate revision, password session and
owner credential generation, and are lost on process restart. Additional
process-wide candidate send/verify bounds prevent edit/retry loops from
resetting the limits (five sends per hour, at least sixty seconds apart,
twenty verification requests per hour, within one runtime instance).
A failed or expired challenge, wrong code, changed session or credential,
or restart cannot promote a candidate. Neither the raw SMTP password nor
the code or test token is saved in SQLite. The settings record contains the
credential reference, nonsecret configuration and bound owner identity only.

The trusted standalone startup can call activeTransport() to obtain the
previously verified SMTP transport for createLocalOwnerAuth. It returns null
if absent, stale, corrupt or missing its credential; this must never prevent
password sign-in. Construction does not connect or send. An activated
or replaced transport is enabled when the application rebuilds the local
auth adapter or restarts through the standalone startup. The previous
transport revision becomes invalid immediately on replacement/disable,
including challenges and OTP-issued sessions, without expiring password
sessions. Changes to external credential files/environment are operator-
managed. An in-process credential snapshot refuses a changed or missing value,
invalidating that active OTP transport and its challenges/sessions. Password
access remains valid; verify a fresh candidate before reactivation. The
snapshot is intentionally not persisted because a password-derived verifier
would expose an offline guessing target. A restart can only check that the
operator-managed reference is present and build a new in-memory snapshot, not
prove the credential is the exact one tested before restart. Operators must
not change the active reference before testing a replacement. Password text
accidentally repeated in host, sender, username or recipient metadata is
rejected before persistence; an unsafe or unavailable projection is withheld.

Current tests exercise actual local password/OTP adapters and SQLite
persistence/restart using synthetic mail, including failed replacement and
activation replay. No live SMTP account is tested. The standalone
HTTP/Settings UI, safe startup reload, and explicit user-driven test-send
integration remain separate work. This is an optional second sign-in
method with password recovery retained; it is not complete OTP-only
initial setup.
