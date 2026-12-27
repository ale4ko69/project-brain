# Shared HTTP runtime

`http-handler.js` is the common request handler for private standalone and
hosted demonstration profiles. It receives the knowledge, chat, identity,
history and optional policy/service adapters from the selected entrypoint. It
does not configure or start hosted services, open deployment databases or
perform indexing. Local startup imports this module directly; the existing
hosted entrypoint re-exports it for backward compatibility.

The current route map and historical browser assets under `demo/` and
`ui/assets/` are retained without modification. Only fixed route mappings
and the pinned Shoelace asset inventory resolve those paths. This extraction
does not yet split the hosted authorization routes and UI policy; future
migration must preserve local/hosted authorization behavior and database
compatibility. Both release allowlists must include `runtime/http-handler.js`
when packaging a revision containing this extraction; its digest is part of
the staged release identity reported by About.
