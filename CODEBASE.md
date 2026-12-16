# CODEBASE.md: repo map

> **Purpose:** a short orientation file so agents (and humans) can navigate this repo without
> exploring. Describes _what is where_; `AGENTS.md` describes _how to change things_. Update when
> structure shifts, not on every new file.

## What this project is

`@todoist/mcp-core` is a **shared TypeScript library** for the Todoist MCP servers
(`@todoist/mcp`, `@todoist/comms-mcp`, `@todoist/automations-mcp`). It is **not a server**:
it ships the tool contract, a tool registrar with hooks for what differs per product, the
wire shaping of tool results, the contract a server offers its host (token validation and the
factory options), and contract test suites each server runs over its own tools.

ESM-only · Node ≥ 24 · no runtime dependencies · the MCP SDK and Zod as peers · vitest ·
oxlint + oxfmt · semantic-release.

## Top-level layout

```
/
├─ src/                   # All source. See tree below.
├─ dist/                  # Build output (tsc). Never edit.
├─ .agents/
│  ├─ skills/             # Skills for agents working on this repo (verify, fix-bug,
│  │                      # build-feature, refactor, write-tests, learn, review-changes)
│  ├─ checks/             # Review checks reviewers and Doistbot apply (AGENTS.md links them)
│  └─ scripts/            # Agent tooling (verify, git hook branch guard, review worktree,
│                         # end-of-turn gate) and its tests. Never shipped (not in `files`)
├─ .claude/skills/        # Links to .agents/skills/, where Claude Code finds them
├─ .claude/settings.json  # End-of-turn gate hooks (.codex/hooks.json for Codex)
├─ .github/workflows/     # CI (lint, test, release), and publish-mcp-registry.yml: a reusable
│                         # workflow the MCP servers call to publish their registry listing
├─ docs/agents.md         # How the agent tooling fits together
├─ docs/mcp-registry.md   # Setting up and running the MCP Registry workflow
├─ AGENTS.md              # Prescriptive rules (what belongs here, code style, README upkeep)
├─ CODEBASE.md            # This file: descriptive map
├─ CLAUDE.md              # Imports AGENTS.md for Claude Code; nothing else
├─ README.md              # Public API docs and the rules for tools
├─ tsconfig.json          # Includes src + tests (type-check, IDE)
├─ tsconfig.build.json    # Excludes *.test.ts (build/dev)
├─ vitest.config.ts       # { globals, root: 'src', include: ['**/*.test.ts'] }
├─ lefthook.yml           # Git hooks: branch guard; pre-commit lint, format, types; pre-push tests
└─ release.config.js      # semantic-release config
```

## Public API surface (`package.json#exports`)

| Subpath                     | Provides                                                                                                                                                                                                                                                                                                                         | Peers it needs                                                                  |
| --------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| `.` (root)                  | The tool types, `createToolRegistrar`, `getToolOutput`, `removeNullFields`, schema cache, annotations, catalogue cache hints                                                                                                                                                                                                     | `@modelcontextprotocol/server`, `zod`                                           |
| `@todoist/mcp-core/host`    | `validateBearerToken`, `TokenValidationError`, the host contract types (`TokenValidationResult`, `ValidateToken`, `McpServerOptions`), and the host's helpers (`isTransientValidationError`, `getValidationRateLimit`, `buildBearerChallenge`, `createTokenVerdictCache`), and `subscribeToConfirmations` to count confirmations | none                                                                            |
| `@todoist/mcp-core/skills`  | `createSkillsRegistrar`, `McpSkill`: serve skills over the `io.modelcontextprotocol/skills` extension                                                                                                                                                                                                                            | `@modelcontextprotocol/server` 2.4 or later                                     |
| `@todoist/mcp-core/testing` | `describeServedSkills`, `describeOutputSchemaNullability`, `describeAdvertisedToolSchemas`, `describeToolAnnotations`, `describeTokenFootprint` and the helpers they use, and `createMockToolRequest`                                                                                                                            | the above; also imports `@modelcontextprotocol/client` and `vitest`, undeclared |

## `src/` tree

```
src/
├─ index.ts               # Root barrel (the `.` export)
├─ tool.ts                # McpTool<Params, Output, Context>, AnyMcpTool, ToolResult,
│                         # RequiredToolAnnotations, ToolSchemaSource (types only)
├─ register-tool.ts       # createToolRegistrar: the registration callback and its hooks
├─ tool-request.ts        # createToolRequest: the ToolRequest each MCP call passes `execute`
│                         # (confirm: ask the user over elicitation, gated on client capabilities;
│                         # reports each settled question and failed lookup), createQuestionContext
├─ confirmation-channel.ts # CONFIRMATION_CHANNEL and publishConfirmation (diagnostics_channel)
├─ isolate.ts             # runIsolated: run a reporting callback whose failure must not reach the call
├─ tool-output.ts         # getToolOutput (content order, JSON copy, null stripping, declared
│                         # fields only), getErrorOutput
├─ sanitize.ts            # removeNullFields, with verbatim keys
├─ tool-schemas.ts        # getToolSchemas: Zod shapes to Standard Schemas with a cached JSON form
├─ annotations.ts         # formatToolTitle, getMcpAnnotations (product title, openWorldHint default)
├─ app-meta.ts            # normalizeToolMeta: both forms of the MCP Apps UI resource
├─ cache-hints.ts         # CATALOGUE_CACHE_HINT(S): how long a 2026-07-28 client keeps the catalogue
├─ subpath.test.ts        # Each package.json export resolves to a build matching its barrel
├─ mcp-registry-workflow.test.ts # Runs publish-mcp-registry.yml's listing, tag and key checks
├─ host/                  # ./host subpath: what a server offers the host that serves it
│  ├─ index.ts            # ./host barrel
│  ├─ server-contract.ts  # TokenValidationResult, ValidateToken, McpServerOptions (types only)
│  ├─ validate-bearer-token.ts # validateBearerToken, TokenValidationError
│  ├─ transient.ts        # isTransientValidationError
│  ├─ rate-limit.ts       # getValidationRateLimit, ValidationRateLimit
│  ├─ challenge.ts        # buildBearerChallenge
│  ├─ confirmations.ts    # subscribeToConfirmations: count what every server settles
│  └─ verdict-cache.ts    # createTokenVerdictCache
├─ skills/                # ./skills subpath: serving skills
│  ├─ index.ts            # ./skills barrel
│  └─ skills.ts           # createSkillsRegistrar, McpSkill
└─ testing/               # ./testing subpath: suites the servers run over their own tools
   ├─ index.ts            # ./testing barrel
   ├─ mock-tool-request.ts # createMockToolRequest: a ToolRequest for calling execute directly
   ├─ served-skills.ts    # describeServedSkills
   ├─ in-memory-client.ts # withClient: an in-memory client connected to a server, then closed
   ├─ nullable-output.ts  # findNullablePaths, describeOutputSchemaNullability
   ├─ advertised-schemas.ts # listAdvertisedTools, describeAdvertisedToolSchemas, readAdvertisedSurface
   ├─ tool-annotations.ts # describeToolAnnotations
   └─ token-footprint.ts  # measureTokenFootprint, describeTokenFootprint
```

Every module has a colocated `<name>.test.ts`.

## How a tool call flows

`createToolRegistrar(options)` returns `register(server, tool)`. Registering compiles the tool's
schemas once (`getToolSchemas`, cached per tool object across servers), titles it
(`getMcpAnnotations`) and fills in its MCP Apps `_meta` (`normalizeToolMeta`). On a call, after the
SDK has validated the arguments: `createContext(tool, serverContext)` builds what `execute`
receives, `wrapExecute` (if given) runs around it, and `getToolOutput` shapes the result, keeping
only the fields the tool's output schema declares. A throw
goes to `onError` (default: log the tool name and error, never the arguments) and comes back to
the model as `getErrorOutput(formatError(error))`. Each question the tool's `ToolRequest` settles,
and each failed lookup for one, goes to `onConfirmation` (default: one fixed JSON line) and is
published on `CONFIRMATION_CHANNEL` for the host.
