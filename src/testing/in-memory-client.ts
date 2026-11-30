import { Client, InMemoryTransport } from '@modelcontextprotocol/client'
import type { McpServer } from '@modelcontextprotocol/server'

/** Connects an in-memory client to `server`, runs `run` with it, then closes both. */
export async function withClient<T>(
    server: McpServer,
    run: (client: Client) => Promise<T>,
): Promise<T> {
    const client = new Client({ name: 'mcp-core-testing', version: '1.0.0' })
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()

    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)])

    try {
        return await run(client)
    } finally {
        await client.close()
        await server.close()
    }
}
