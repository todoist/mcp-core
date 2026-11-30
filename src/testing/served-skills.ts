import { Client, InMemoryTransport } from '@modelcontextprotocol/client'
import { SkillsClient } from '@modelcontextprotocol/client/ext/skills'
import type { McpServer } from '@modelcontextprotocol/server'
import { describe, expect, it } from 'vitest'
import type { McpSkill } from '../skills/skills.js'
import { readAdvertisedSurface } from './advertised-schemas.js'

export type ServedSkillsConfig = {
    /** Builds a fresh server with the skills registered. Called once per test. */
    createServer: () => McpServer
    /** Every skill the server should serve. */
    skills: readonly McpSkill[]
}

/** A tool named in a skill, by the convention that skills name tools in bold: **find-tasks**. */
const BOLD_NAME = /\*\*([a-z][a-z-]*)\*\*/g

async function withSkillsClient<T>(
    server: McpServer,
    run: (skills: SkillsClient) => Promise<T>,
): Promise<T> {
    const client = new Client({ name: 'mcp-core-testing', version: '1.0.0' })
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)])
    try {
        return await run(new SkillsClient(client))
    } finally {
        await client.close()
        await server.close()
    }
}

/**
 * Registers tests that the server serves exactly `skills`, as a skills-aware client reads them:
 *
 * - every skill is listed, and no other;
 * - every listed file reads back matching its listing, which a client checks before using it;
 * - every tool a skill names in bold is one the server advertises, so a renamed or removed tool
 *   cannot leave a skill pointing at nothing;
 * - the instructions never route to a skill, since only clients that support skills can load one,
 *   while every client reads the instructions.
 */
export function describeServedSkills({ createServer, skills }: ServedSkillsConfig): void {
    describe('served skills', () => {
        it('serves exactly these skills to a client that supports them', async () => {
            const names = await withSkillsClient(createServer(), async (client) => {
                expect(client.supported).toBe(true)
                const { skills: entries } = await client.list()
                return entries.map((entry) => entry.frontmatter.name)
            })

            expect(names.sort()).toEqual(skills.map((skill) => skill.name).sort())
        })

        it('serves every listed file exactly as its listing describes', async () => {
            const files = await withSkillsClient(createServer(), async (client) => {
                const { skills: entries } = await client.list()
                const read: { uri: string; verified: boolean }[] = []
                for (const entry of entries) {
                    const resources = entry.resources === 'dynamic' ? [] : entry.resources
                    for (const resource of resources) {
                        const file = await client.read(entry, resource.uri)
                        read.push({ uri: file.uri, verified: file.verified })
                    }
                }
                return read
            })

            expect(files.map((file) => file.uri).sort()).toEqual(
                skills
                    .flatMap((skill) =>
                        Object.keys(skill.files).map((path) => `skill://${skill.name}/${path}`),
                    )
                    .sort(),
            )
            expect(files.filter((file) => !file.verified)).toEqual([])
        })

        it('names only tools the server advertises', async () => {
            const { tools } = await readAdvertisedSurface(createServer())
            const advertised = new Set(tools.map((tool) => tool.name))
            const named = skills.flatMap((skill) =>
                Object.values(skill.files).flatMap((text) =>
                    [...text.matchAll(BOLD_NAME)].map((match) => match[1] ?? ''),
                ),
            )

            expect(named.filter((name) => !advertised.has(name))).toEqual([])
        })

        // A skill named with an ordinary word ("templates") can only be caught by the
        // instructions mentioning skills at all.
        it('is not routed to from the server instructions', async () => {
            const { instructions = '' } = await readAdvertisedSurface(createServer())
            const hyphenated = skills
                .map((skill) => skill.name)
                .filter((name) => name.includes('-'))

            expect(instructions).not.toMatch(/\bskills?\b/i)
            expect(hyphenated.filter((name) => instructions.includes(name))).toEqual([])
        })
    })
}
