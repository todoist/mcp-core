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
     * Return undefined to send none. A throw is noted on stderr, and the error result goes out
     * without `_meta`.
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
 * A JSON copy of what `errorMeta` returned, when that is a non-empty object. Copying reads every
 * getter and refuses values the wire can't carry, such as a BigInt, here rather than in the SDK,
 * where either would replace the error result. Its failure never reaches the call.
 */
function readErrorMeta(
    errorMeta: (error: unknown) => Record<string, unknown> | undefined,
    error: unknown,
): Record<string, unknown> | undefined {
    try {
        const meta: unknown = JSON.parse(JSON.stringify(errorMeta(error)) ?? 'null')
        const usable =
            typeof meta === 'object' &&
            meta !== null &&
            !Array.isArray(meta) &&
            Object.keys(meta).length > 0
        return usable ? (meta as Record<string, unknown>) : undefined
    } catch (failure) {
        noteErrorMetaFailure(failure)
        return undefined
    }
}

function noteErrorMetaFailure(failure: unknown): void {
    const note = { level: 'warn', message: 'MCP error metadata failed' }
    try {
        console.error(JSON.stringify({ ...note, error: describeError(failure) }))
    } catch {
        // A failure that can't be described still leaves the error result as it was.
        console.error(JSON.stringify(note))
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
