import type {
    CallToolResult,
    InputRequiredResult,
    McpServer,
    ServerContext,
    ToolCallback,
} from '@modelcontextprotocol/server'
import type { z } from 'zod'
import { getMcpAnnotations } from './annotations.js'
import { normalizeToolMeta } from './app-meta.js'
import { publishConfirmation } from './confirmation-channel.js'
import { describeError, runIsolated } from './isolate.js'
import { getErrorOutput, getToolOutput, type ToolOutputOptions } from './tool-output.js'
import { type ConfirmationReport, createToolRequest } from './tool-request.js'
import { getToolSchemas } from './tool-schemas.js'
import type { AnyMcpTool, ExecuteResult, ToolRequest } from './tool.js'

/**
 * How a question a tool asked was settled, reported once per key per call, or a lookup for its
 * wording that failed, reported each time one fails. `key` is the question's own key.
 */
export type ConfirmationEvent<Context> = {
    tool: AnyMcpTool<Context>
    /** As the SDK validated them. Write tools carry user content here, so log with care. */
    args: Record<string, unknown>
} & ConfirmationReport

/** A tool call that threw. */
export type ToolFailure<Context> = {
    tool: AnyMcpTool<Context>
    /** As the SDK validated them. Write tools carry user content here, so log with care. */
    args: Record<string, unknown>
    error: unknown
}

export type ToolRegistrarOptions<Context> = ToolOutputOptions & {
    /** Names the product in every tool title: "Todoist" gives "Todoist: Find Tasks". */
    titlePrefix: string
    /** Builds what `execute` receives. Called on every run, so on every retry `wrapExecute` makes. */
    createContext: (tool: AnyMcpTool<Context>, serverContext: ServerContext) => Context
    /** Turns whatever a tool threw into text the model can act on. */
    formatError: (error: unknown) => string
    /**
     * Runs around every `execute`, for retries, request tagging or rewriting the result. `run`
     * calls the tool; return its result, or a changed copy of it.
     */
    wrapExecute?: (
        tool: AnyMcpTool<Context>,
        run: () => ExecuteResult<z.ZodRawShape>,
    ) => ExecuteResult<z.ZodRawShape>
    /**
     * Called when a tool throws, before the error is returned to the model. The default logs the
     * tool name and the error, never the arguments.
     */
    onError?: (failure: ToolFailure<Context>) => void
    /**
     * Adds `_meta` to the error result a thrown error becomes, so a host can tell kinds of failure
     * apart without reading the text, such as a rate limit from a broken call. Clients receive it
     * with the result, so return a bounded classification, never IDs, arguments or error text.
     * Only vendor-prefixed keys such as `com.example/kind` are sent, and none whose prefix has a
     * `modelcontextprotocol` or `mcp` label: MCP reserves the rest. Return undefined to send none. A throw is noted on stderr, and the error result goes out without
     * `_meta`.
     */
    errorMeta?: (error: unknown) => Record<string, unknown> | undefined
    /**
     * Called when a question a tool asked is settled (confirmed, declined, or unavailable because
     * the client cannot ask) and when a lookup made only to word one fails. The default logs one
     * JSON line with a fixed message per event, never the arguments, so a log-based metric can
     * count them. Each event is also published on `CONFIRMATION_CHANNEL` for the host, whatever
     * this does. Neither can fail the call: a throw or a rejected promise is noted on stderr.
     */
    onConfirmation?: (event: ConfirmationEvent<Context>) => void
}

/** Registers one tool on one server. */
export type RegisterTool<Context> = (server: McpServer, tool: AnyMcpTool<Context>) => void

function logToolFailure({ tool, error }: { tool: { name: string }; error: unknown }): void {
    console.error(`Error executing tool ${tool.name}:`, error)
}

function logConfirmation(
    server: string,
    event: { tool: { name: string } } & ConfirmationReport,
): void {
    const line =
        event.kind === 'settled'
            ? {
                  level: 'info',
                  message: 'MCP tool confirmation settled',
                  server,
                  tool: event.tool.name,
                  outcome: event.outcome,
              }
            : {
                  level: 'warn',
                  message: 'MCP confirmation lookup failed',
                  server,
                  tool: event.tool.name,
                  subject: event.subject,
                  error: describeError(event.error),
              }
    console.error(JSON.stringify(line))
}

/**
 * Whether `key` is a vendor's own `_meta` key, such as `com.example/kind`. MCP reserves unprefixed
 * keys and some prefixes, and the SDK validates some of them, so a reserved key with the wrong
 * value would replace the error result. This refuses any prefix with a `modelcontextprotocol` or
 * `mcp` label, wherever it sits: stricter than MCP, which reserves only some positions, so no
 * reserved key gets through.
 */
function isVendorKey(key: string): boolean {
    const slash = key.indexOf('/')
    if (slash <= 0 || slash === key.length - 1) return false
    const labels = key.slice(0, slash).split('.')
    return labels.every(
        (label) =>
            /^[a-z](?:[a-z0-9-]*[a-z0-9])?$/i.test(label) &&
            !/^(?:modelcontextprotocol|mcp)$/i.test(label),
    )
}

/**
 * The vendor keys of what `errorMeta` returned, copied through JSON, or undefined when none are
 * left. Copying reads every getter and refuses values the wire can't carry, such as a BigInt,
 * here rather than in the SDK, where either would replace the error result. Its failure never
 * reaches the call.
 */
function readErrorMeta(
    errorMeta: (error: unknown) => Record<string, unknown> | undefined,
    error: unknown,
): Record<string, unknown> | undefined {
    try {
        const meta: unknown = errorMeta(error)
        if (typeof meta !== 'object' || meta === null || Array.isArray(meta)) return undefined
        // Keys are picked before any value is read, so a dropped key's value can't fail the rest.
        const kept = Object.keys(meta).filter(isVendorKey)
        if (kept.length === 0) return undefined
        const record = meta as Record<string, unknown>
        const copy = JSON.parse(
            JSON.stringify(Object.fromEntries(kept.map((key) => [key, record[key]]))),
        ) as Record<string, unknown>
        return Object.keys(copy).length > 0 ? copy : undefined
    } catch (failure) {
        noteErrorMetaFailure(failure)
        return undefined
    }
}

/** Best effort: nothing here may replace the error result, not even a failing stderr. */
function noteErrorMetaFailure(failure: unknown): void {
    try {
        let detail: string | undefined
        try {
            detail = describeError(failure)
        } catch {
            // Some thrown values can't be turned into text; the note goes without it.
        }
        console.error(
            JSON.stringify({
                level: 'warn',
                message: 'MCP error metadata failed',
                ...(detail === undefined ? {} : { error: detail }),
            }),
        )
    } catch {
        // The error result goes out as it was.
    }
}

/**
 * Returns a function that registers tools on an MCP server with the shared behaviour: cached
 * JSON schemas, annotations with a product title, MCP Apps `_meta` filled in for both kinds of
 * host, results shaped by `getToolOutput`, and a thrown error returned to the model as an
 * `isError` result instead of failing the request.
 *
 * Build one per server when the context depends on the server's credentials.
 */
export function createToolRegistrar<Context>({
    titlePrefix,
    createContext,
    formatError,
    wrapExecute,
    onError = logToolFailure,
    onConfirmation = (event) => logConfirmation(titlePrefix, event),
    errorMeta,
    ...outputOptions
}: ToolRegistrarOptions<Context>): RegisterTool<Context> {
    return (server, tool) => {
        // `AnyMcpTool` declares `args` as `never` so that tools of every parameter shape can be
        // held in one collection. Widening it back is safe here and only here: the SDK has
        // already validated `args` against this tool's own `inputSchema` before invoking the
        // callback.
        const execute = tool.execute as (
            args: Record<string, unknown>,
            context: Context,
            request: ToolRequest,
        ) => ExecuteResult<z.ZodRawShape>

        const { input: inputSchema, output: outputSchema } = getToolSchemas(tool)

        const callback: ToolCallback<typeof inputSchema> = async (
            args,
            serverContext,
        ): Promise<CallToolResult | InputRequiredResult> => {
            try {
                const request = createToolRequest(server, serverContext, (report) => {
                    // Counting a confirmation must never change how the call goes.
                    runIsolated('publish', () =>
                        publishConfirmation(
                            report.kind === 'settled'
                                ? {
                                      server: titlePrefix,
                                      tool: tool.name,
                                      kind: 'settled',
                                      outcome: report.outcome,
                                  }
                                : {
                                      server: titlePrefix,
                                      tool: tool.name,
                                      kind: 'lookup-failed',
                                      subject: report.subject,
                                  },
                        ),
                    )
                    runIsolated('onConfirmation', () => onConfirmation({ tool, args, ...report }))
                })
                const run = () => execute(args, createContext(tool, serverContext), request)
                const result = await (wrapExecute ? wrapExecute(tool, run) : run())
                if (result.inputRequired) return result.inputRequired
                return getToolOutput(result, { ...outputOptions, outputSchema })
            } catch (error) {
                onError({ tool, args, error })
                const result = getErrorOutput(formatError(error))
                const meta = errorMeta && readErrorMeta(errorMeta, error)
                return meta ? { ...result, _meta: meta } : result
            }
        }

        server.registerTool(
            tool.name,
            {
                description: tool.description,
                inputSchema,
                ...(outputSchema ? { outputSchema } : {}),
                annotations: getMcpAnnotations(tool, titlePrefix),
                ...(tool._meta ? { _meta: normalizeToolMeta(tool._meta) } : {}),
            },
            callback,
        )
    }
}
