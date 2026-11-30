import {
    acceptedContent,
    CLIENT_CAPABILITIES_META_KEY,
    type ClientCapabilities,
    type ElicitRequestFormParams,
    inputRequired,
    type McpServer,
    type ServerContext,
} from '@modelcontextprotocol/server'
import { z } from 'zod'
import type { Confirmation, QuestionContext, SettledOutcome, ToolRequest } from './tool.js'

const confirmationContent = z.object({ confirm: z.boolean() })

// Ticked by default, so accepting the form means yes and declining it means no.
const confirmationForm: ElicitRequestFormParams['requestedSchema'] = {
    type: 'object',
    properties: { confirm: { type: 'boolean', title: 'Confirm', default: true } },
    required: ['confirm'],
}

/**
 * Whether the client can show a form. On 2026-07-28 each request declares its capabilities in
 * its envelope; on 2025-11-25 they were declared once at `initialize`. A stateless 2025 request
 * has neither, and so cannot be asked anything.
 */
function canAskWithForm(server: McpServer, serverContext: ServerContext): boolean {
    const envelope: Record<string, unknown> | undefined = serverContext.mcpReq.envelope
    const declared =
        (envelope?.[CLIENT_CAPABILITIES_META_KEY] as ClientCapabilities | undefined) ??
        server.server.getClientCapabilities()
    const elicitation = declared?.elicitation
    if (elicitation === undefined) return false
    // An empty object declares form mode alone; a client that names its modes has to name form.
    return elicitation.form !== undefined || elicitation.url === undefined
}

/**
 * The context a question's `message` function is built with. `onLookupFailed` hears each lookup
 * that failed and fell back, and not one whose `fatal` accepted the error and threw.
 */
export function createQuestionContext(
    onLookupFailed: (subject: string, error: unknown) => void,
): QuestionContext {
    return {
        async lookUp(subject, lookup, { fatal } = {}) {
            try {
                return await lookup()
            } catch (error) {
                if (fatal?.(error)) throw error
                onLookupFailed(subject, error)
                return undefined
            }
        },
    }
}

/** What a call's confirmations report: how a question was settled, or a failed lookup for one. */
export type ConfirmationReport =
    | { kind: 'settled'; key: string; outcome: SettledOutcome }
    | { kind: 'lookup-failed'; key: string; subject: string; error: unknown }

/**
 * The `ToolRequest` a tool receives for one MCP call. `report` hears how each question was
 * settled, once per key however often the tool reads it (a retry runs the tool again with the
 * same request), and each lookup for a question's wording that failed.
 */
export function createToolRequest(
    server: McpServer,
    serverContext: ServerContext,
    report: (event: ConfirmationReport) => void = () => undefined,
): ToolRequest {
    const settled = new Set<string>()

    function settle<Outcome extends SettledOutcome>(key: string, outcome: Outcome): Outcome {
        if (!settled.has(key)) {
            settled.add(key)
            report({ kind: 'settled', key, outcome })
        }
        return outcome
    }

    function answer(key: string): 'confirmed' | 'declined' | undefined {
        const responses = serverContext.mcpReq.inputResponses
        if (responses === undefined || !(key in responses)) return undefined
        const content = acceptedContent(responses, key, confirmationContent)
        return settle(key, content?.confirm === true ? 'confirmed' : 'declined')
    }

    return {
        answer,
        async confirm({ key, message }): Promise<Confirmation> {
            const given = answer(key)
            if (given) return { status: given }
            if (!canAskWithForm(server, serverContext)) {
                return { status: settle(key, 'unavailable') }
            }
            return {
                status: 'asking',
                result: {
                    inputRequired: inputRequired({
                        inputRequests: {
                            [key]: inputRequired.elicit({
                                message:
                                    typeof message === 'function'
                                        ? await message(
                                              createQuestionContext((subject, error) =>
                                                  report({
                                                      kind: 'lookup-failed',
                                                      key,
                                                      subject,
                                                      error,
                                                  }),
                                              ),
                                          )
                                        : message,
                                requestedSchema: confirmationForm,
                            }),
                        },
                    }),
                },
            }
        },
    }
}
