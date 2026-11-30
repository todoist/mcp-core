import {
    Client,
    type ClientCapabilities,
    InMemoryTransport,
    StreamableHTTPClientTransport,
} from '@modelcontextprotocol/client'
import { createMcpHandler, McpServer } from '@modelcontextprotocol/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { type ConfirmationMessage, subscribeToConfirmations } from './host/confirmations.js'
import {
    type ConfirmationEvent,
    createToolRegistrar,
    type ToolRegistrarOptions,
} from './register-tool.js'
import type { Confirmation, McpTool } from './tool.js'

/** The note is gone: asking about it would be pointless, since the delete would fail too. */
class NoteGoneError extends Error {}

type Notes = {
    remove: (id: string) => Promise<void>
    getTitle: (id: string) => Promise<string>
    /** How many people a post would reach. */
    audience: () => number
    post: () => Promise<void>
}

const deleteNote = {
    name: 'delete-note',
    description: 'Deletes a note.',
    parameters: { id: z.string() },
    outputSchema: { deleted: z.boolean() },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true },
    async execute({ id }, notes, request?) {
        const confirmation: Confirmation = (await request?.confirm({
            key: 'delete',
            message: async ({ lookUp }) => {
                const title = await lookUp('note', () => notes.getTitle(id), {
                    fatal: (error) => error instanceof NoteGoneError,
                })
                return `Delete ${title ? `"${title}"` : `note ${id}`}? It cannot be restored.`
            },
        })) ?? { status: 'unavailable' }
        if (confirmation.status === 'asking') return confirmation.result
        if (confirmation.status === 'declined') {
            return { textContent: `Kept note ${id}.`, structuredContent: { deleted: false } }
        }
        await notes.remove(id)
        const how = confirmation.status === 'confirmed' ? 'with confirmation' : 'without asking'
        return { textContent: `Deleted note ${id} ${how}.`, structuredContent: { deleted: true } }
    },
} satisfies McpTool<{ id: z.ZodString }, { deleted: z.ZodBoolean }, Notes>

/**
 * Asks only when a post would reach 10 people or more, so whether it asks can change between the
 * call that asks and the one that carries the answer.
 */
const postNote = {
    name: 'post-note',
    description: 'Posts a note to everyone.',
    parameters: {},
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
    async execute(_args, notes, request?) {
        // An answer already given stands, whatever the audience is now.
        const given = request?.answer('notify')
        if (given === 'declined') return { textContent: 'Not posted.' }
        if (given === undefined && notes.audience() >= 10) {
            const confirmation = await request?.confirm({
                key: 'notify',
                message: `Notify ${notes.audience()} people?`,
            })
            if (confirmation?.status === 'asking') return confirmation.result
            if (confirmation?.status === 'declined') return { textContent: 'Not posted.' }
        }
        await notes.post()
        return { textContent: 'Posted.' }
    },
} satisfies McpTool<Record<string, never>, Record<string, never>, Notes>

type ElicitAnswer =
    | { action: 'accept'; content: { confirm: boolean } }
    | { action: 'decline' }
    | { action: 'cancel' }

/** What the client declares under `capabilities.elicitation`; `{}` means form mode alone. */
type ConnectOptions = { elicitation?: ClientCapabilities['elicitation'] }

const remove = vi.fn<Notes['remove']>(async () => undefined)
const getTitle = vi.fn<Notes['getTitle']>(async () => 'Groceries')
const post = vi.fn<Notes['post']>(async () => undefined)
let audienceSize = 11
/** Runs as the client is asked a question, before it answers. */
let onAsked: (() => void) | undefined
const clients: Client[] = []
const confirmationEvents: ConfirmationEvent<Notes>[] = []
const recordEvent: ToolRegistrarOptions<Notes>['onConfirmation'] = (event) => {
    confirmationEvents.push(event)
}
/** The registrar's hook; `undefined` leaves the default logger in place. */
let onConfirmation: ToolRegistrarOptions<Notes>['onConfirmation'] = recordEvent

afterEach(async () => {
    remove.mockClear()
    getTitle.mockReset()
    getTitle.mockImplementation(async () => 'Groceries')
    confirmationEvents.length = 0
    onConfirmation = recordEvent
    post.mockClear()
    audienceSize = 11
    onAsked = undefined
    await Promise.all(clients.splice(0).map((client) => client.close()))
})

function buildServer(): McpServer {
    const server = new McpServer({ name: 'notes', version: '1.0.0' })
    const register = createToolRegistrar<Notes>({
        titlePrefix: 'Notes',
        createContext: () => ({ remove, getTitle, post, audience: () => audienceSize }),
        formatError: (error) => `Failed: ${error instanceof Error ? error.message : 'unknown'}`,
        ...(onConfirmation ? { onConfirmation } : {}),
    })
    register(server, deleteNote)
    register(server, postNote)
    return server
}

/** A client that records each question it is asked and answers with `answer`; none when omitted. */
function buildClient(
    answer: ElicitAnswer | undefined,
    { modern = false, elicitation = {} }: ConnectOptions & { modern?: boolean } = {},
) {
    const questions: unknown[] = []
    const client = new Client(
        { name: 'test', version: '1.0.0' },
        {
            ...(answer ? { capabilities: { elicitation } } : {}),
            ...(modern ? { versionNegotiation: { mode: { pin: '2026-07-28' as const } } } : {}),
        },
    )
    if (answer) {
        client.setRequestHandler('elicitation/create', async (request) => {
            questions.push(request.params)
            onAsked?.()
            return answer
        })
    }
    clients.push(client)
    return { client, questions }
}

/** Connects over the 2025-11-25 handshake, where the SDK asks the client itself. */
async function connectLegacy(answer?: ElicitAnswer, options: ConnectOptions = {}) {
    const { client, questions } = buildClient(answer, options)
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
    await Promise.all([buildServer().connect(serverTransport), client.connect(clientTransport)])
    return { client, questions }
}

/**
 * Connects to an HTTP handler that builds a server per request: on 2026-07-28 (`modern`) the
 * client answers and calls the tool again; on 2025-11-25 the requests are stateless.
 */
async function connectOverHttp(
    answer?: ElicitAnswer,
    options: ConnectOptions & { modern?: boolean } = {},
) {
    const { client, questions } = buildClient(answer, options)
    const handler = createMcpHandler(buildServer)
    const transport = new StreamableHTTPClientTransport(new URL('http://localhost/mcp'), {
        fetch: (input, init) => handler.fetch(new Request(input, init)),
    })
    await client.connect(transport)
    return { client, questions }
}

async function deleteN1(client: Client) {
    const result = await client.callTool({ name: 'delete-note', arguments: { id: 'n1' } })
    return {
        text: result.content.map((block) => (block.type === 'text' ? block.text : '')).at(-1),
        structuredContent: result.structuredContent,
    }
}

describe.each([
    ['2025-11-25', connectLegacy],
    [
        '2026-07-28',
        (answer?: ElicitAnswer, options: ConnectOptions = {}) =>
            connectOverHttp(answer, { ...options, modern: true }),
    ],
])('ToolRequest.confirm on %s', (_revision, connect) => {
    it('asks the user, then runs the tool once they confirm', async () => {
        const { client, questions } = await connect({
            action: 'accept',
            content: { confirm: true },
        })

        const result = await deleteN1(client)

        // The box arrives ticked, so accepting the form is what confirms.
        expect(questions).toEqual([
            expect.objectContaining({
                message: 'Delete "Groceries"? It cannot be restored.',
                requestedSchema: {
                    type: 'object',
                    properties: { confirm: { type: 'boolean', title: 'Confirm', default: true } },
                    required: ['confirm'],
                },
            }),
        ])
        // Built for the question only, not again on the call that carries the answer.
        expect(getTitle).toHaveBeenCalledTimes(1)
        expect(result).toEqual({
            text: 'Deleted note n1 with confirmation.',
            structuredContent: { deleted: true },
        })
        expect(remove).toHaveBeenCalledTimes(1)
    })

    it('does nothing when the user declines', async () => {
        const { client } = await connect({ action: 'decline' })

        const result = await deleteN1(client)

        expect(result).toEqual({ text: 'Kept note n1.', structuredContent: { deleted: false } })
        expect(remove).not.toHaveBeenCalled()
    })

    // The tool runs again once the user answers, and by then the post may reach fewer people than
    // when it asked: the answer given still stands.
    it('keeps a decline given before the audience shrank below where the tool asks', async () => {
        const { client, questions } = await connect({ action: 'decline' })
        onAsked = () => {
            audienceSize = 9
        }

        const result = await client.callTool({ name: 'post-note', arguments: {} })

        expect(questions).toEqual([expect.objectContaining({ message: 'Notify 11 people?' })])
        expect(result.content.at(-1)).toEqual({ type: 'text', text: 'Not posted.' })
        expect(post).not.toHaveBeenCalled()
    })

    it('reads no answer, and asks nothing, on a call that carries none', async () => {
        const { client, questions } = await connect({ action: 'decline' })
        audienceSize = 9

        const result = await client.callTool({ name: 'post-note', arguments: {} })

        expect(questions).toEqual([])
        expect(result.content.at(-1)).toEqual({ type: 'text', text: 'Posted.' })
        expect(post).toHaveBeenCalledTimes(1)
    })

    it('treats a dismissed form as declined', async () => {
        const { client } = await connect({ action: 'cancel' })

        const result = await deleteN1(client)

        expect(result).toEqual({ text: 'Kept note n1.', structuredContent: { deleted: false } })
        expect(remove).not.toHaveBeenCalled()
    })

    it('treats an accepted form with confirm unticked as declined', async () => {
        const { client } = await connect({ action: 'accept', content: { confirm: false } })

        const result = await deleteN1(client)

        expect(result).toEqual({ text: 'Kept note n1.', structuredContent: { deleted: false } })
        expect(remove).not.toHaveBeenCalled()
    })

    // Asking a client that cannot show a form would fail the whole call, so the tool is told the
    // question cannot be asked and decides for itself.
    it('reports the question as unavailable to a client without elicitation', async () => {
        const { client } = await connect()

        const result = await deleteN1(client)

        expect(result).toEqual({
            text: 'Deleted note n1 without asking.',
            structuredContent: { deleted: true },
        })
        expect(remove).toHaveBeenCalledTimes(1)
        expect(getTitle).not.toHaveBeenCalled()
    })

    it('reports the question as unavailable to a client that only opens URLs', async () => {
        const { client, questions } = await connect(
            { action: 'accept', content: { confirm: true } },
            { elicitation: { url: {} } },
        )

        const result = await deleteN1(client)

        expect(questions).toEqual([])
        expect(result).toEqual({
            text: 'Deleted note n1 without asking.',
            structuredContent: { deleted: true },
        })
    })
})

// The server built for a stateless 2025 request never saw the client's initialize, so it has no
// capabilities to go on and no channel to ask over: the call has to go ahead without asking
// rather than fail or wait on a question nobody can see.
describe('ToolRequest.confirm on stateless 2025-11-25 HTTP', () => {
    it('reports the question as unavailable even when the client declared elicitation', async () => {
        const { client, questions } = await connectOverHttp({
            action: 'accept',
            content: { confirm: true },
        })

        const result = await deleteN1(client)

        expect(questions).toEqual([])
        expect(result).toEqual({
            text: 'Deleted note n1 without asking.',
            structuredContent: { deleted: true },
        })
    })
})

// Another integration can call a tool's execute directly, with no MCP request behind it: the
// confirmation is then unavailable, and the result reads like any other.
describe('a tool called directly', () => {
    it('acts without asking', async () => {
        const result = await deleteNote.execute(
            { id: 'n1' },
            { remove, getTitle, post, audience: () => audienceSize },
        )

        expect(result.textContent).toBe('Deleted note n1 without asking.')
        expect(remove).toHaveBeenCalledWith('n1')
        expect(getTitle).not.toHaveBeenCalled()
    })
})

/** What the registrar reported, without the tool and arguments every event carries. */
function reported() {
    return confirmationEvents.map(({ tool, args: _args, ...report }) => ({
        tool: tool.name,
        ...report,
    }))
}

describe.each([
    ['2025-11-25', connectLegacy],
    [
        '2026-07-28',
        (answer?: ElicitAnswer, options: ConnectOptions = {}) =>
            connectOverHttp(answer, { ...options, modern: true }),
    ],
])('confirmation reports on %s', (_revision, connect) => {
    it.each([
        ['confirmed', { action: 'accept', content: { confirm: true } }],
        ['declined', { action: 'decline' }],
        ['declined', { action: 'accept', content: { confirm: false } }],
    ] as const)('reports a question the user answered as %s, once', async (outcome, answer) => {
        const { client } = await connect(answer)

        await deleteN1(client)

        expect(reported()).toEqual([
            { tool: 'delete-note', kind: 'settled', key: 'delete', outcome },
        ])
        expect(confirmationEvents.map((event) => event.args)).toEqual([{ id: 'n1' }])
    })

    it('reports a question the client cannot ask as unavailable', async () => {
        const { client } = await connect()

        await deleteN1(client)

        expect(reported()).toEqual([
            { tool: 'delete-note', kind: 'settled', key: 'delete', outcome: 'unavailable' },
        ])
    })

    it('reports an answer the tool read without asking again', async () => {
        const { client } = await connect({ action: 'decline' })
        onAsked = () => {
            audienceSize = 9
        }

        await client.callTool({ name: 'post-note', arguments: {} })

        expect(reported()).toEqual([
            { tool: 'post-note', kind: 'settled', key: 'notify', outcome: 'declined' },
        ])
    })

    it('reports nothing for a question the tool never asked', async () => {
        const { client } = await connect({ action: 'decline' })
        audienceSize = 9

        await client.callTool({ name: 'post-note', arguments: {} })

        expect(reported()).toEqual([])
    })

    // The name only makes the question clearer, so a failed lookup must not stop the delete.
    it('asks without the name when the lookup for it fails, and reports the failure', async () => {
        getTitle.mockRejectedValue(new Error('Notes are down'))
        const { client, questions } = await connect({
            action: 'accept',
            content: { confirm: true },
        })

        const result = await deleteN1(client)

        expect(questions).toEqual([
            expect.objectContaining({ message: 'Delete note n1? It cannot be restored.' }),
        ])
        expect(result.text).toBe('Deleted note n1 with confirmation.')
        expect(reported()).toEqual([
            {
                tool: 'delete-note',
                kind: 'lookup-failed',
                key: 'delete',
                subject: 'note',
                error: new Error('Notes are down'),
            },
            { tool: 'delete-note', kind: 'settled', key: 'delete', outcome: 'confirmed' },
        ])
    })

    it('fails the call, asking nothing, when the lookup fails in a way the tool marks fatal', async () => {
        getTitle.mockRejectedValue(new NoteGoneError('Note n1 is gone'))
        const { client, questions } = await connect({
            action: 'accept',
            content: { confirm: true },
        })

        const result = await deleteN1(client)

        expect(questions).toEqual([])
        expect(result.text).toBe('Failed: Note n1 is gone')
        expect(remove).not.toHaveBeenCalled()
        expect(reported()).toEqual([])
    })

    it('publishes each event for the host, with bounded values only', async () => {
        const messages: ConfirmationMessage[] = []
        const unsubscribe = subscribeToConfirmations((message) => messages.push(message))
        getTitle.mockRejectedValue(new Error('Notes are down'))
        try {
            const { client } = await connect({ action: 'decline' })
            await deleteN1(client)
        } finally {
            unsubscribe()
        }

        expect(messages).toEqual([
            { server: 'Notes', tool: 'delete-note', kind: 'lookup-failed', subject: 'note' },
            { server: 'Notes', tool: 'delete-note', kind: 'settled', outcome: 'declined' },
        ])
    })

    it.each([
        [
            'throws',
            () => {
                throw new Error('Broke')
            },
        ],
        ['rejects', async () => Promise.reject(new Error('Broke'))],
    ])('goes ahead, noting it on stderr, when the hook or a subscriber %s', async (_how, fail) => {
        onConfirmation = fail
        const unsubscribe = subscribeToConfirmations(fail)
        const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined)
        try {
            const { client } = await connect({ action: 'accept', content: { confirm: true } })

            const result = await deleteN1(client)
            // A rejection is noted once its promise settles.
            await new Promise((resolve) => setImmediate(resolve))

            expect(result.text).toBe('Deleted note n1 with confirmation.')
            expect(
                consoleError.mock.calls.map(([line]) => JSON.parse(String(line)).stage).sort(),
            ).toEqual(['onConfirmation', 'subscriber'])
        } finally {
            unsubscribe()
            consoleError.mockRestore()
        }
    })

    it('logs one fixed JSON line per event by default', async () => {
        onConfirmation = undefined
        getTitle.mockRejectedValue(
            new AggregateError([new Error('Not in space A'), new Error('Not in space B')]),
        )
        const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined)
        try {
            const { client } = await connect({ action: 'decline' })
            await deleteN1(client)

            expect(consoleError.mock.calls.map(([line]) => JSON.parse(String(line)))).toEqual([
                {
                    level: 'warn',
                    message: 'MCP confirmation lookup failed',
                    server: 'Notes',
                    tool: 'delete-note',
                    subject: 'note',
                    error: 'Not in space A; Not in space B',
                },
                {
                    level: 'info',
                    message: 'MCP tool confirmation settled',
                    server: 'Notes',
                    tool: 'delete-note',
                    outcome: 'declined',
                },
            ])
        } finally {
            consoleError.mockRestore()
        }
    })
})

// A server that retries a failed run calls execute again with the same request, and a question
// settled on the first run must not be counted twice.
describe('confirmation reports across retries', () => {
    it('reports a question settled on a run that is retried once', async () => {
        let runs = 0
        const archiveNote = {
            name: 'archive-note',
            description: 'Archives a note.',
            parameters: {},
            annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true },
            async execute(_args, _notes, request?) {
                await request?.confirm({ key: 'archive', message: 'Archive it?' })
                runs += 1
                if (runs === 1) throw new Error('Flaky')
                return { textContent: 'Archived.' }
            },
        } satisfies McpTool<Record<string, never>, Record<string, never>, Notes>
        const server = new McpServer({ name: 'notes', version: '1.0.0' })
        createToolRegistrar<Notes>({
            titlePrefix: 'Notes',
            createContext: () => ({ remove, getTitle, post, audience: () => audienceSize }),
            formatError: String,
            wrapExecute: (_tool, run) => run().catch(() => run()),
            onConfirmation: recordEvent,
        })(server, archiveNote)
        const { client } = buildClient(undefined)
        const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
        await Promise.all([server.connect(serverTransport), client.connect(clientTransport)])

        const result = await client.callTool({ name: 'archive-note', arguments: {} })

        expect(result.content.at(-1)).toEqual({ type: 'text', text: 'Archived.' })
        expect(runs).toBe(2)
        expect(reported()).toEqual([
            { tool: 'archive-note', kind: 'settled', key: 'archive', outcome: 'unavailable' },
        ])
    })
})
