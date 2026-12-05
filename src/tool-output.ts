import type { CallToolResult, ContentBlock, StandardSchemaV1 } from '@modelcontextprotocol/server'
import { removeNullFields, type RemoveNullFieldsOptions } from './sanitize.js'
import type { ToolResult } from './tool.js'

export type ToolOutputOptions = RemoveNullFieldsOptions & {
    /**
     * Also send `structuredContent` as a JSON text block, for clients that ignore
     * `structuredContent`. Defaults to true.
     */
    structuredContentAsText?: boolean
}

type StructuredContent = Record<string, unknown>

/**
 * The payload with only the fields `outputSchema` declares. The advertised output schema allows no
 * other properties, and a client that checks the result against it rejects the whole call over a
 * single extra field, such as one an API added to an object the tool hands back as is. Parsing
 * with the same schema drops them. It also applies the schema itself, so its `catch`, `default` and
 * `transform` nodes rewrite values on the way out. A payload that doesn't match is returned
 * unchanged, so the SDK reports the mismatch as it would have.
 */
function toDeclaredFields(
    value: StructuredContent,
    outputSchema: StandardSchemaV1<StructuredContent> | undefined,
): StructuredContent {
    if (!outputSchema) {
        return value
    }
    const checked = outputSchema['~standard'].validate(value)
    if (checked instanceof Promise) {
        // An asynchronous check can't hold up a synchronous result. Its outcome is unused, but a
        // rejection must not go unhandled.
        checked.catch(() => undefined)
        return value
    }
    return checked.issues ? value : checked.value
}

/**
 * Shapes a tool's result into an MCP `CallToolResult`.
 *
 * Content order is fixed: the tool's own content items, then the structured payload as JSON text,
 * then the prose summary. A client that surfaces only a text `content[0]` (the OpenAI Responses
 * API drops `structuredContent`) then gets the payload rather than the summary.
 *
 * Pass the tool's `outputSchema` to send only the fields it declares; `createToolRegistrar` does.
 */
export function getToolOutput(
    { textContent, structuredContent, contentItems }: ToolResult,
    {
        structuredContentAsText = true,
        outputSchema,
        ...sanitizeOptions
    }: ToolOutputOptions & { outputSchema?: StandardSchemaV1<StructuredContent> } = {},
): CallToolResult {
    const sanitized = structuredContent
        ? toDeclaredFields(removeNullFields(structuredContent, sanitizeOptions), outputSchema)
        : undefined

    const content: ContentBlock[] = [...(contentItems ?? [])]
    if (structuredContentAsText && sanitized !== undefined) {
        content.push({ type: 'text', text: JSON.stringify(sanitized) })
    }
    if (textContent) {
        content.push({ type: 'text', text: textContent })
    }

    return {
        content,
        ...(sanitized === undefined ? {} : { structuredContent: sanitized }),
    }
}

/** A tool error the model can read and act on. */
export function getErrorOutput(message: string): CallToolResult {
    return {
        content: [{ type: 'text', text: message }],
        isError: true,
    }
}
