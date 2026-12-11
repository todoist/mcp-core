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

const handlers: { close(): Promise<void> }[] = []

afterEach(async () => {
    await Promise.all(handlers.splice(0).map((handler) => handler.close()))
})

/** A server with one of everything a client lists, a resource it reads, and a skill. */
function buildServer() {
    const server = new McpServer(
        { name: 'notes', version: '1.0.0' },
        { capabilities: { tools: {} }, cacheHints: CATALOGUE_CACHE_HINTS },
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

/** Sends one 2026-07-28 request, with the envelope these clients put on every request. */
async function send(method: string, params: { uri?: string } = {}) {
    const handler = createMcpHandler(buildServer)
    handlers.push(handler)
    const response = await handler.fetch(
        new Request('http://localhost/mcp', {
            method: 'POST',
            headers: {
                'content-type': 'application/json',
                accept: 'application/json, text/event-stream',
                'mcp-protocol-version': '2026-07-28',
                'mcp-method': method,
                ...(params.uri ? { 'mcp-name': params.uri } : {}),
            },
            body: JSON.stringify({
                jsonrpc: '2.0',
                id: 1,
                method,
                params: {
                    ...params,
                    _meta: {
                        'io.modelcontextprotocol/protocolVersion': '2026-07-28',
                        'io.modelcontextprotocol/clientInfo': { name: 'test', version: '1.0.0' },
                        'io.modelcontextprotocol/clientCapabilities': {},
                    },
                },
            }),
        }),
    )
    const text = await response.text()
    const json = text.startsWith('{')
        ? text
        : text
              .split('\n')
              .find((line) => line.startsWith('data: '))
              ?.slice('data: '.length)
    if (!json) throw new Error(`No message in the response to ${method}`)
    return JSON.parse(json).result
}

describe('CATALOGUE_CACHE_HINTS', () => {
    it.each([
        'server/discover',
        'tools/list',
        'prompts/list',
        'resources/list',
        'resources/templates/list',
    ])('lets a client keep %s for an hour, to itself', async (method) => {
        expect(await send(method)).toMatchObject({ ttlMs: 3_600_000, cacheScope: 'private' })
    })

    it('lets a client keep the skills for an hour too, when the registrar is given the hint', async () => {
        expect(await send('skills/list')).toMatchObject({ ttlMs: 3_600_000, cacheScope: 'private' })
    })

    // A resource can carry the user's data, so a server opts each static one in itself.
    it('leaves what a resource reads uncached', async () => {
        expect(await send('resources/read', { uri: 'notes://today' })).toMatchObject({
            ttlMs: 0,
            cacheScope: 'private',
        })
    })
})
