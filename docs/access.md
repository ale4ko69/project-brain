# Authentication and permissions

A configurable authentication service authenticates identity; Project Brain authorizes local access. The demonstration uses verified email OTP sessions and administrator-managed invitations, limited duration and daily request allowance. The provider is configured at deployment time. App administrator and invited viewer privileges are separate from the identity service. Verified email, role, sources and quotas are display-only profile facts; answer preferences do not grant access.

Guests may see their own profile and chat, permitted public sources, and selected read-only demonstration statistics. Administrative invitation records, notification bodies, user lists, private sources and secrets are never included in guest projections. Session expiry and invitation revocation are checked before protected actions. GitHub login, external API tokens and MCP are not enabled in the current demonstration.

A future MCP deployment must use configurable auth base URL, client identifier, path prefix and client header, with separate local authorization and permissions. Actual URLs and credentials belong only in private deployment configuration and must not be committed.

The System Instructions setting stores an individual preference only under the verified subject, separate from profile access grants; no shared browser localStorage is used. Saving or clearing a preference does not invoke a model.
