import { McpServer } from '@modelcontextprotocol/server'
import { describe, expect, it } from 'vitest'
import { withClient } from './in-memory-client.js'

describe('withClient', () => {
    it('hands over a connected client, then closes the server however the run ends', async () => {
        const server = new McpServer(
            { name: 'fixture', version: '1.0.0' },
            { instructions: 'Hello.' },
        )

        await expect(
            withClient(server, async (client) => {
                expect(client.getInstructions()).toBe('Hello.')
                throw new Error('Run failed')
            }),
        ).rejects.toThrow('Run failed')
        expect(server.isConnected()).toBe(false)
    })
})
