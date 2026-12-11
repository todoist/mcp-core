import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client'
import { SkillsClient } from '@modelcontextprotocol/client/ext/skills'
import { createMcpHandler, McpServer, ResourceTemplate } from '@modelcontextprotocol/server'
import { afterEach, describe, expect, it } from 'vitest'
import { CATALOGUE_CACHE_HINT, CATALOGUE_CACHE_HINTS } from './index.js'
import { createSkillsRegistrar } from './skills/index.js'

const registerSkills = createSkillsRegistrar(
    [
        {
            name: 'plan-my-day',
            files: {
                'SKILL.md':
                    '---\nname: plan-my-day\ndescription: Plan the day. Use when asked what to do today.\n---\n',
            },
        },
    ],
    { cacheHint: CATALOGUE_CACHE_HINT },
)

const closers: { close(): Promise<void> }[] = []

afterEach(async () => {
    await Promise.all(closers.splice(0).map((closer) => closer.close()))
})

/** A server with one of everything a client lists, a resource it reads, and a skill. */
function buildServer() {
    const server = new McpServer(
        { name: 'notes', version: '1.0.0' },
        { cacheHints: CATALOGUE_CACHE_HINTS },
    )
    server.registerTool('find-notes', { description: 'Finds notes.' }, async () => ({
        content: [{ type: 'text', text: 'none' }],
    }))
    server.registerPrompt('plan', { description: 'Plans the day.' }, async () => ({
        messages: [{ role: 'user', content: { type: 'text', text: 'Plan my day.' } }],
    }))
    server.registerResource('today', 'notes://today', {}, async (uri) => ({
        contents: [{ uri: uri.href, text: 'Nothing due.' }],
    }))
    server.registerResource(
        'note',
        new ResourceTemplate('notes://note/{id}', { list: undefined }),
        {},
        async (uri) => ({ contents: [{ uri: uri.href, text: 'A note.' }] }),
    )
    registerSkills(server)
    return server
}

/** A 2026-07-28 client of an HTTP handler that builds a server per request. */
async function connect() {
    const handler = createMcpHandler(buildServer)
    const client = new Client(
        { name: 'test', version: '1.0.0' },
        { versionNegotiation: { mode: { pin: '2026-07-28' } } },
    )
    closers.push(handler, client)
    await client.connect(
        new StreamableHTTPClientTransport(new URL('http://localhost/mcp'), {
            fetch: (input, init) => handler.fetch(new Request(input, init)),
        }),
    )
    return client
}

describe('CATALOGUE_CACHE_HINTS', () => {
    it.each([
        ['server/discover', (client: Client) => client.discover()],
        ['tools/list', (client: Client) => client.listTools()],
        ['prompts/list', (client: Client) => client.listPrompts()],
        ['resources/list', (client: Client) => client.listResources()],
        ['resources/templates/list', (client: Client) => client.listResourceTemplates()],
        ['skills/list', (client: Client) => new SkillsClient(client).list()],
    ])('lets a client keep %s for an hour, to itself', async (_method, request) => {
        expect(await request(await connect())).toMatchObject({
            ttlMs: 3_600_000,
            cacheScope: 'private',
        })
    })

    // A resource can carry the user's data, so a server opts each static one in itself.
    it('leaves what a resource reads uncached', async () => {
        const client = await connect()

        expect(await client.readResource({ uri: 'notes://today' })).toMatchObject({
            ttlMs: 0,
            cacheScope: 'private',
        })
    })
})
