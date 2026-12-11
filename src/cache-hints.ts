/**
 * How long a client on protocol revision 2026-07-28 may keep a server's catalogue (its tool,
 * prompt and resource lists, `server/discover` and its skills): an hour, to itself. The catalogue
 * changes only when a new version is deployed, so a client sees a deploy within the hour. Without
 * a hint, each of these results is sent with `ttlMs: 0` and the client fetches it again every
 * time. Private, because the endpoint is authenticated and what a server lists can differ between
 * users and deployments, so a shared cache must not serve one client's catalogue to another.
 *
 * Pass it to `createSkillsRegistrar` as `cacheHint` for the skills.
 */
export const CATALOGUE_CACHE_HINT = Object.freeze({
    ttlMs: 60 * 60 * 1000,
    cacheScope: 'private' as const,
})

/**
 * `CATALOGUE_CACHE_HINT` for every method that returns the catalogue, to pass to `McpServer` as
 * `cacheHints`. `resources/read` is left out: a resource can carry the user's data, so a server
 * gives each resource that only changes on deploy its own `cacheHint` when it registers it.
 */
export const CATALOGUE_CACHE_HINTS = Object.freeze({
    'server/discover': CATALOGUE_CACHE_HINT,
    'tools/list': CATALOGUE_CACHE_HINT,
    'prompts/list': CATALOGUE_CACHE_HINT,
    'resources/list': CATALOGUE_CACHE_HINT,
    'resources/templates/list': CATALOGUE_CACHE_HINT,
})
