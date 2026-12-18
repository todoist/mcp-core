# @todoist/mcp-core

Shared core for Todoist's MCP servers ([todoist-mcp](https://github.com/todoist/todoist-mcp), [comms-mcp](https://github.com/todoist/comms-mcp) and the Automations MCP server): the tool contract, tool registration, how a tool result is shaped for the wire, the contract a server offers the host that serves it, and the contract test suites every server runs over its own tools.

TypeScript, ESM-only, Node ≥ 24, npm ≥ 11.

## Install

```bash
npm install @todoist/mcp-core
```

Previously published as `@doist/mcp-core`.

The MCP SDK and Zod are peer dependencies, so the server and the core share one copy of each. That matters: a host that serves several MCP servers unwraps them with `instanceof McpServer`, which fails against a second copy of the SDK.

| Peer                           | Range    |
| ------------------------------ | -------- |
| `@modelcontextprotocol/server` | `^2.2.0` |
| `zod`                          | `^4.3.0` |

`./skills` and `./testing` need `@modelcontextprotocol/server` 2.4 or later, the first with the skills extension. The root entry and `./host` work with 2.2.

`./testing` also imports `vitest` (4.1 or later) and `@modelcontextprotocol/client` (2.4 or later), from the server's own devDependencies. They are deliberately not peers: npm installs a peer of a production dependency in production, so declaring them would put vitest in every server's `npm ci --omit=dev`.

## What's in it

| Module              | Key exports                                                                                                                                                                                                                                                                                                                                            |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `tool`              | `McpTool`, `AnyMcpTool`, `ToolResult`, `ExecuteResult`, `ToolRequest`, `Confirmation`, `SettledOutcome`, `QuestionContext`, `InputRequiredToolResult`, `RequiredToolAnnotations`, `ToolSchemaSource` (types)                                                                                                                                           |
| `register-tool`     | `createToolRegistrar`, `ToolRegistrarOptions`, `RegisterTool`, `ToolFailure`, `ConfirmationEvent`                                                                                                                                                                                                                                                      |
| `tool-request`      | `ConfirmationReport` (type)                                                                                                                                                                                                                                                                                                                            |
| `tool-output`       | `getToolOutput`, `getErrorOutput`, `ToolOutputOptions`                                                                                                                                                                                                                                                                                                 |
| `sanitize`          | `removeNullFields`, `RemoveNullFieldsOptions`                                                                                                                                                                                                                                                                                                          |
| `tool-schemas`      | `getToolSchemas`, `ToolSchemas`                                                                                                                                                                                                                                                                                                                        |
| `annotations`       | `getMcpAnnotations`, `formatToolTitle`                                                                                                                                                                                                                                                                                                                 |
| `cache-hints`       | `CATALOGUE_CACHE_HINT`, `CATALOGUE_CACHE_HINTS`                                                                                                                                                                                                                                                                                                        |
| `app-meta`          | `normalizeToolMeta`                                                                                                                                                                                                                                                                                                                                    |
| `host` (subpath)    | `validateBearerToken`, `ValidateBearerTokenOptions`, `TokenValidationError`, `TokenValidationResult`, `ValidateToken`, `McpServerOptions`, `isTransientValidationError`, `getValidationRateLimit`, `ValidationRateLimit`, `buildBearerChallenge`, `createTokenVerdictCache`, `subscribeToConfirmations`, `CONFIRMATION_CHANNEL`, `ConfirmationMessage` |
| `skills` (subpath)  | `createSkillsRegistrar`, `McpSkill`, `SkillsRegistrarOptions`                                                                                                                                                                                                                                                                                          |
| `testing` (subpath) | `createMockToolRequest`, `MockToolRequest`, `describeServedSkills`, `ServedSkillsConfig`, `describeOutputSchemaNullability`, `describeAdvertisedToolSchemas`, `describeToolAnnotations`, `describeTokenFootprint`, `measureTokenFootprint`, `findNullablePaths`, `listAdvertisedTools`                                                                 |

## Usage

### Defining a tool

`McpTool<Params, Output, Context>` is generic over what each call receives, so each server picks its own context: an API client, or an object carrying one with an abort signal and a progress reporter. A server usually aliases it with its context filled in.

```ts
import type { McpTool } from '@todoist/mcp-core'
import { z } from 'zod'
import type { NotesApi } from './notes-api.js'

type NotesTool<P extends z.ZodRawShape, O extends z.ZodRawShape = Record<string, never>> = McpTool<
    P,
    O,
    NotesApi
>

export const findNotes = {
    name: 'find-notes',
    description: 'Finds notes whose text contains the search term.',
    parameters: { searchText: z.string().describe('Text to look for.') },
    outputSchema: { notes: z.array(z.object({ id: z.string(), text: z.string() })) },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
    async execute({ searchText }, api) {
        const notes = await api.search(searchText)
        return { textContent: `Found ${notes.length} notes.`, structuredContent: { notes } }
    },
} satisfies NotesTool<
    { searchText: z.ZodString },
    { notes: z.ZodArray<z.ZodObject<{ id: z.ZodString; text: z.ZodString }>> }
>
```

### Registering tools

`createToolRegistrar` returns a function that registers tools on a server. Everything that differs between products comes in through its options:

```ts
import { McpServer } from '@modelcontextprotocol/server'
import { createToolRegistrar } from '@todoist/mcp-core'

export function getMcpServer({ token }: { token: string }): McpServer {
    const server = new McpServer({ name: 'notes-mcp-server', version: '1.0.0' })
    const api = new NotesApi(token)

    const register = createToolRegistrar<NotesApi>({
        titlePrefix: 'Notes',
        createContext: () => api,
        formatError: (error) => (error instanceof Error ? error.message : 'Something went wrong.'),
        // Optional: runs around every call, for retries, request tagging or rewriting the result.
        wrapExecute: (tool, run) => withRetry(run),
        // Optional: replaces the default log line, which never includes the arguments.
        onError: ({ tool, error }) => logger.error({ tool: tool.name, error }),
        // Optional: `_meta` for the error result, so a host can count kinds of failure apart.
        errorMeta: (error) =>
            error instanceof RateLimitError
                ? { 'com.example/error-kind': 'rate_limited' }
                : undefined,
        // Optional: replaces the default log line for each settled question and failed lookup.
        // Never log `key` or `args`: a key can be an item's ID, and arguments carry user content.
        onConfirmation: (event) =>
            logger.info({
                tool: event.tool.name,
                kind: event.kind,
                ...(event.kind === 'settled'
                    ? { outcome: event.outcome }
                    : { subject: event.subject }),
            }),
    })
    for (const tool of [findNotes]) register(server, tool)

    return server
}
```

For each tool this:

- compiles its input and output schemas to JSON Schema 2020-12 once per process, however many servers register it;
- titles it "`<titlePrefix>`: `<Title Case Name>`" and defaults `openWorldHint` to false, with the tool's own annotations winning;
- fills in both forms of an MCP Apps UI resource (`_meta.ui.resourceUri` and `_meta['ui/resourceUri']`) when the tool sets one;
- passes `execute` a `ToolRequest` as its third argument, below;
- shapes every result with `getToolOutput`, below, except a question for the user (`inputRequired`), which goes out as is;
- catches anything `execute` throws, passes it to `onError`, and returns `formatError`'s text to the model as an `isError` result, with the vendor-prefixed keys of `errorMeta`'s object, such as `com.example/kind`, as its `_meta` (none whose prefix has a `modelcontextprotocol` or `mcp` label, which is stricter than MCP's own reservation; clients receive it too, so keep it to a classification, never IDs, arguments or error text);
- reports how each question the tool asked was settled, and each lookup for its wording that failed, to `onConfirmation` and to the host (below).

`createContext` receives the tool and the SDK's `ServerContext`, so a long-running tool can read `serverContext.mcpReq.signal` or send progress notifications.

### Asking the user before acting

A tool about to do something that cannot be undone can ask the user first. `request.confirm` resolves to where the question stands. `message` is a string, or a function when building it costs a lookup:

```ts
async execute({ id }, api, request?) {
    const confirmation = (await request?.confirm({
        key: 'delete',
        // Built only when the question is asked: not on the retry carrying the answer, nor for
        // a client that cannot ask.
        message: async ({ lookUp }) => {
            const note = await lookUp('note', () => api.get(id))
            return `Delete ${note ? `"${note.title}"` : `note ${id}`}? It cannot be restored.`
        },
    })) ?? { status: 'unavailable' }
    if (confirmation.status === 'asking') return confirmation.result
    if (confirmation.status === 'declined') return { textContent: `Kept note ${id}.` }
    await api.delete(id) // 'confirmed', or 'unavailable': the client cannot ask
    return { textContent: `Deleted note ${id}.` }
}
```

`lookUp` runs a lookup made only to word the question. The name makes the question clearer, but a failed lookup must not stop an action the user may well confirm, so it resolves to `undefined` and the question names the item by its ID instead. Pass `{ fatal: (error) => … }` for errors that mean the action cannot succeed either, such as a project the user has no access to: those are thrown, and the call fails before asking.

- `asking`: return `result`. The client shows the question as a form with one ticked "Confirm" box, then calls the tool again with the same arguments and the answer. This works on both protocol revisions: on 2026-07-28 the client sends the call again itself; on 2025-11-25 the SDK asks the client and runs the tool again.
- `confirmed` or `declined`: the call carries the answer. Declining, dismissing the form, or unticking the box all count as declined.
- `unavailable`: the client declared no form elicitation, the request is a stateless 2025-11-25 one whose server never saw the client's capabilities, or the tool was called directly rather than over MCP (`request` is then absent). Asking anyway would fail the call, so the tool decides as it would have without asking.

Declare `request` optional (`request?`), so the tool can still be called with two arguments. Give each distinct question its own `key` (such as the item's ID when confirming several in one run): the answer is found by key, so a reused key would act on later items without asking. The tool runs from the top again once the user answers, so nothing may be written before `confirm`. The answer comes from the client: it stops a model acting alone, but is not proof the user saw the question. A `wrapExecute` that rewrites results must keep `inputRequired`.

When whether to ask can change between the call that asks and the one that carries the answer (a post that asks only above some audience size, say), read `request.answer(key)` first. It returns `'confirmed'` or `'declined'` when the call carries an answer, and `undefined` otherwise, and never asks, so an answer the user gave still stands when the condition no longer holds:

```ts
const given = request?.answer('notify')
if (given === 'declined') return { textContent: 'Not posted.' }
if (given === undefined && (await api.audience(channelId)) >= 10) {
    const confirmation = await request?.confirm({ key: 'notify', message: 'Notify everyone?' })
    if (confirmation?.status === 'asking') return confirmation.result
    if (confirmation?.status === 'declined') return { textContent: 'Not posted.' }
}
```

#### Counting confirmations

Each call reports how each of its questions was settled, once per key however often the tool reads it, retries included: `confirmed`, `declined`, or `unavailable` for a client that cannot ask. It also reports each lookup that failed, every time one does, with its `subject`. A question still being asked is reported once its answer arrives.

- `onConfirmation` hears each event, with the tool and its arguments. The default logs one JSON line with a fixed message, `MCP tool confirmation settled` with `outcome` or `MCP confirmation lookup failed` with `subject` and the error, plus `server` (the `titlePrefix`) and `tool`, and never the arguments, so a log-based metric can count them.
- Every event is also published on the `CONFIRMATION_CHANNEL` diagnostics channel, whatever `onConfirmation` does, for the host to count (below).

Neither can fail the call: a throw, or a promise that rejects, is noted on stderr (`MCP confirmation reporting failed`) instead, so a broken counter shows up.

### Serving skills

A skill is a workflow a client loads into the model's context only when a task calls for it, served over the `io.modelcontextprotocol/skills` extension. Guidance too long for the `instructions` block, which every request carries, can be spelled out there in full. Only some clients load skills, so routing and safety rules stay in the instructions and tool descriptions.

```ts
import { McpServer } from '@modelcontextprotocol/server'
import { CATALOGUE_CACHE_HINT } from '@todoist/mcp-core'
import { createSkillsRegistrar, type McpSkill } from '@todoist/mcp-core/skills'

const planMyDay: McpSkill = {
    name: 'plan-my-day',
    files: {
        'SKILL.md': `---
name: plan-my-day
description: Plan the user's day. Use when they ask what to work on today.
---

Read today's tasks with **find-tasks**, then propose an order.
`,
    },
}

// Once per process: the listing's file digests are hashed on first use and kept.
const registerSkills = createSkillsRegistrar([planMyDay], { cacheHint: CATALOGUE_CACHE_HINT })

export function getMcpServer(): McpServer {
    const server = new McpServer({ name: 'notes', version: '1.0.0' })
    registerSkills(server) // before the server connects
    return server
}
```

`SKILL.md` starts with YAML frontmatter whose `name` equals the skill's `name` and whose `description` says what it does and when to reach for it: that is all a model sees until it loads the skill. Other files are served next to it under `skill://<name>/`. Skill names must be unique, or `createSkillsRegistrar` throws. Reserve bold for tool names (`**find-tasks**`): `describeServedSkills` checks each bold word against the tools the server advertises, so ordinary emphasis in bold fails it.

### Caching the catalogue

On protocol revision 2026-07-28, a client keeps a server's catalogue (its tool, prompt and resource lists and `server/discover`) for as long as the server says. A server that says nothing sends `ttlMs: 0`, and the client fetches each list again every time it needs one. The catalogue changes only when a new version is deployed, so pass `CATALOGUE_CACHE_HINTS` as `cacheHints`: each client keeps each list for an hour, to itself, since what a server lists can differ between users.

```ts
import { McpServer } from '@modelcontextprotocol/server'
import { CATALOGUE_CACHE_HINTS } from '@todoist/mcp-core'
import type { McpServerOptions } from '@todoist/mcp-core/host'

export function getMcpServer({ listChanged = true }: McpServerOptions): McpServer {
    return new McpServer(
        { name: 'notes', version: '1.0.0' },
        {
            // On each kind of list the server serves: this one has tools, prompts and resources.
            capabilities: {
                tools: { listChanged },
                prompts: { listChanged },
                resources: { listChanged },
            },
            cacheHints: CATALOGUE_CACHE_HINTS,
        },
    )
}
```

`resources/read` is left out, since a resource can carry the user's data: give a resource that changes only on deploy its own `cacheHint` when registering it, and pass `CATALOGUE_CACHE_HINT` to `createSkillsRegistrar` for the skills. Clients on earlier revisions never see the hints.

### The wire shape of a result

`getToolOutput` turns a `ToolResult` into a `CallToolResult`:

1. Nulls and empty objects are stripped from `structuredContent` (`removeNullFields`). Empty arrays stay. Pass `verbatimKeys` for keys whose nulls mean something, such as a stored JSON Schema.
2. Fields the tool's output schema doesn't declare are dropped, when `outputSchema` is given (the registrar always passes it). The advertised schema allows no other properties, and a client that checks the result rejects the whole call over one extra field, such as one an API added to an object the tool returns as is. The payload is parsed with the schema, so its own `catch`, `default` and `transform` nodes rewrite values too: `.optional().catch(undefined)` drops a value the schema doesn't accept instead of failing the call. A payload that doesn't match the schema is sent unchanged, for the SDK to report.
3. `content` is, in order: the tool's own `contentItems`, then `structuredContent` as a JSON text block, then `textContent`. A client that reads only a text `content[0]` (the OpenAI Responses API drops `structuredContent`) still gets the payload.
4. `structuredContentAsText: false` leaves the JSON block out, for deployments whose clients all read `structuredContent`.

### Serving a server from a host

`@todoist/mcp-core/host` is the contract between a server package and a host that serves several of them, such as todoist-ai-integrations. Every server exports the same two shapes:

- `getMcpServer(options)`, taking `McpServerOptions` (`{ token, baseUrl?, listChanged? }`), or `McpServerOptions & { ... }` when it needs more;
- a `ValidateToken`: `(token, baseUrl?) => Promise<'valid' | 'invalid' | 'forbidden'>`.

`listChanged` says whether the server tells clients its tool, prompt and resource lists can change, and defaults to true. A client told they can holds a `subscriptions/listen` stream open to hear about a change, so a host whose servers never send list-changed notifications passes `listChanged: false`: each listen is then acknowledged with nothing to send and closes at once, and a client sees a deploy when its cached catalogue expires (see [Caching the catalogue](#caching-the-catalogue)). A server honours it by setting `listChanged` in its capabilities for each of `tools`, `prompts` and `resources` it serves, skills served by `createSkillsRegistrar` counting as resources: the SDK advertises a change to any list it serves unless told otherwise.

A validator resolves only with a verdict on the token and rejects for anything else, so the host can retry a failure without caching it as a verdict. `validateBearerToken` builds one from a status-only `GET`:

```ts
import { validateBearerToken, type ValidateToken } from '@todoist/mcp-core/host'

export const validateNotesToken: ValidateToken = (token, baseUrl = 'https://notes.example.com') =>
    validateBearerToken({ url: `${baseUrl}/api/v1/me`, token })
```

| The API answers                       | `validateBearerToken`                                                                                                                                                 |
| ------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 2xx                                   | `valid`                                                                                                                                                               |
| 401                                   | `invalid`: the host sends a 401 `invalid_token` challenge, and the client refreshes its token                                                                         |
| 403                                   | `forbidden`, or whatever `classifyForbidden(response)` returns                                                                                                        |
| any other status, a redirect included | throws `TokenValidationError`, whose `httpStatusCode` lets the host treat a 5xx as transient and a 429 as rate-limited, with the `Retry-After` as `retryAfterSeconds` |
| nothing within `timeoutMs` (5s)       | rejects with the `TimeoutError`                                                                                                                                       |
| a network failure                     | rejects with the error unchanged                                                                                                                                      |

The body is drained unread, so a change to the response's shape can't misclassify a token and the connection goes back to the pool. Redirects aren't followed: a sign-in page that answers 200 would otherwise pass for an accepted token. Pass `classifyForbidden` when a 403 can also mean a refusal that consent can't lift, `headers` to tag the request, and `fetch` when the server's API client has its own transport (a proxy from `HTTPS_PROXY`, say), so validation goes the same way as every other call.

On the host's side, four helpers turn a validator's answer into a response, whatever the HTTP framework:

```ts
import {
    buildBearerChallenge,
    createTokenVerdictCache,
    getValidationRateLimit,
    isTransientValidationError,
} from '@todoist/mcp-core/host'

const verdicts = createTokenVerdictCache({ ttlMs: 120_000, maxEntries: 10_000 })

async function checkToken(token: string, baseUrl: string): Promise<Response | 'proceed'> {
    let result = verdicts.get(token, baseUrl)
    if (!result) {
        try {
            result = await validateNotesToken(token, baseUrl)
        } catch (error) {
            const rateLimit = getValidationRateLimit(error)
            if (rateLimit) {
                // Never cached, and not let through: the same limit would refuse the request.
                const retryAfter = String(rateLimit.retryAfterSeconds ?? 60)
                return new Response(null, { status: 429, headers: { 'Retry-After': retryAfter } })
            }
            if (isTransientValidationError(error)) return 'proceed' // or a 503; never cached
            throw error
        }
        verdicts.set(token, baseUrl, result)
    }
    if (result === 'valid') return 'proceed'
    const forbidden = result === 'forbidden'
    return new Response(null, {
        status: forbidden ? 403 : 401,
        headers: {
            'WWW-Authenticate': buildBearerChallenge({
                error: forbidden ? 'insufficient_scope' : 'invalid_token',
                resourceMetadataUrl:
                    'https://notes.example.com/.well-known/oauth-protected-resource/mcp',
                scopes: ['notes:read', 'notes:write'],
            }),
        },
    })
}
```

- `isTransientValidationError`: a timeout, a dropped or refused connection, or a 5xx, the rejections worth retrying. A redirect, a 404 or a 429 is not.
- `getValidationRateLimit`: for a 429, the API rate-limiting the token's user, `{ retryAfterSeconds }` from its `Retry-After` (undefined when it sent none, so the host picks a wait); undefined for anything else. Answer 429 with `Retry-After` rather than letting the request through, where the same limit would refuse it again.
- `buildBearerChallenge`: `Bearer`, with `error="…"`, `resource_metadata="…"` and `scope="…"` (from `scopes`, space-separated) when given. Pass `error: 'invalid_token'` on a 401 for a token that was sent and refused, `'insufficient_scope'` on a 403, and no `error` when the request carried no token (RFC 6750 §3.1). MCP clients request the challenge's `scope` ahead of the metadata's `scopes_supported`, so pass the resource's scopes to help a client that never reads the metadata.
- `createTokenVerdictCache`: verdicts keyed by token and base URL, kept for `ttlMs`, the oldest dropped when full.
- `subscribeToConfirmations`: hears every confirmation the servers in the process settle, and every failed lookup, as a `ConfirmationMessage` carrying only bounded values (`server`, `tool`, and an `outcome` or `subject`), to count them. Every copy of this package publishes on the same channel, so one subscription covers servers built against different versions. It returns a function that stops listening. The listener runs inside the tool call. A throw, or a promise that rejects, is noted on stderr and never reaches the call.

```ts
import { subscribeToConfirmations } from '@todoist/mcp-core/host'

subscribeToConfirmations((message) => {
    const reason = message.kind === 'settled' ? message.outcome : message.subject
    metrics.increment(`mcp.confirmation.${message.kind}`, {
        server: message.server,
        tool: message.tool,
        reason,
    })
})
```

### Contract tests

`@todoist/mcp-core/testing` holds suites a server runs over its own tool registry:

```ts
import {
    describeAdvertisedToolSchemas,
    describeOutputSchemaNullability,
} from '@todoist/mcp-core/testing'
import { getMcpServer } from './mcp-server.js'
import { registeredTools } from './tool-registry.js'

describeOutputSchemaNullability(registeredTools)
describeAdvertisedToolSchemas({
    tools: registeredTools,
    createServer: () => getMcpServer({ token: 'test-token' }),
})
```

- `describeOutputSchemaNullability`: one test per tool, failing on any output field that admits `null`.
- `describeAdvertisedToolSchemas`: the server advertises exactly these tools, each with JSON Schema 2020-12 schemas matching a direct Zod conversion.

Both take any `{ name, parameters, outputSchema? }`, so a server can run them before its tools move to `McpTool`.

Two more read only what a client receives, so they restate nothing about registration:

```ts
import { describeTokenFootprint, describeToolAnnotations } from '@todoist/mcp-core/testing'
import { encode } from 'gpt-tokenizer'

const createServer = () => getMcpServer({ token: 'test-token' })

describeTokenFootprint({
    createServer,
    countTokens: (text) => encode(text).length,
    budget: 13_250,
})
describeToolAnnotations({
    createServer,
    expected: {
        'find-notes': {
            title: 'Notes: Find Notes',
            readOnlyHint: true,
            destructiveHint: false,
            idempotentHint: true,
        },
    },
})
```

- `describeTokenFootprint`: the fixed cost every session pays (the `tools/list` payload as one array, plus `instructions`) stays under `budget`, and either half going missing fails too. It prints the cost per tool. Treat the budget as a ratchet: a rise needs justifying in the change that causes it. `measureTokenFootprint` returns the same numbers. The tokenizer is yours to pass, so mcp-core depends on none.
- `describeToolAnnotations`: every advertised tool has exactly the expected annotations, title and defaults included (`openWorldHint` defaults to false), and every expected tool is advertised. Clients decide from these whether a call needs the user's confirmation.

A server that serves skills runs `describeServedSkills({ createServer, skills })`. It checks:

- the server serves exactly those skills;
- every file reads back matching its listing, as a client checks before using it;
- every tool a skill names in bold is advertised;
- the instructions never route to a skill, since only some clients can load one.

`createMockToolRequest(status)` stands in for the `ToolRequest` when a test calls a tool's `execute` directly. Every question settles as `status`. With `asking`, it builds each message as a real request does, `lookUp` included, and records it in `questions`, with any failed lookup in `lookupFailures`:

```ts
import { createMockToolRequest } from '@todoist/mcp-core/testing'

const request = createMockToolRequest('asking')
await deleteNote.execute({ id: 'n1' }, api, request)
expect(request.questions).toEqual([
    { key: 'delete', message: 'Delete "Groceries"? It cannot be restored.' },
])
```

## Publishing to the MCP Registry

Alongside the package, this repository holds a reusable GitHub Actions workflow that publishes a server's `server.json` listing to the [official MCP Registry](https://registry.modelcontextprotocol.io/) from a release tag. Servers call it from their release workflow, pinned to a commit. Setup, inputs, retries and key rotation are in [`docs/mcp-registry.md`](docs/mcp-registry.md).

## Rules for tools

These hold for every Todoist MCP server. Where the core can enforce one, it says how.

- **Output schemas never use `.nullable()`.** Results are stripped of nulls before the SDK validates them, so a nullable field promises a value the tool can never send, and the call fails with "Output validation error" once it is stripped. Declare the field `.optional()` and leave the key out (`foo: value ?? undefined`). `describeOutputSchemaNullability` enforces this.
- **Annotations describe the tool's worst case.** They are per tool, not per action, so a tool that groups several operations is annotated for the riskiest one. `readOnlyHint: true` only when nothing is persisted and nothing user-visible happens (a file or a shareable link counts). `openWorldHint: true` when the tool reaches anyone outside the user's own account: notifying another person, or producing a public URL. `destructiveHint: true` when it deletes, overwrites, replaces prior state, removes access or is otherwise hard to undo; sending a notification is additive, not destructive. `RequiredToolAnnotations` makes the three hints mandatory.
- **Describe an output field only where the schema can't.** Output schemas are sent on every `tools/list`, and shared ones are inlined once per tool. Describe units and formats, conventions, unions, conditional presence and non-obvious meaning; leave off anything that restates the field name or lists enum values. Input descriptions are how a model learns to call the tool, and should be as full as they need to be.
- **Clear an optional field with a string, not `null`.** Some providers, Gemini in particular, handle a nullable input badly. Use a descriptive sentinel (`"unassign"`, `"remove"`) and document it in the field's description.
- **Batch write tools report per-item failures, never throw.** Settle each item on its own and return the ones that failed alongside the ones that succeeded, even when every item fails. A thrown error hides what was written, so a retry writes it twice.
- **Never log tool arguments by default.** Write tools carry user content in them. The default `onError` logs the tool name and the error only.

## Licence

MIT
