import { Client, InMemoryTransport } from '@modelcontextprotocol/client'
import { SkillsClient } from '@modelcontextprotocol/client/ext/skills'
import { McpServer } from '@modelcontextprotocol/server'
import { afterEach, describe, expect, it } from 'vitest'
import { createSkillsRegistrar, type McpSkill } from './skills.js'

const planMyDay: McpSkill = {
    name: 'plan-my-day',
    files: {
        'SKILL.md': `---
name: plan-my-day
description: Plan the user's day. Use when they ask what to work on today.
---

# Plan my day

Read today's notes, then propose an order.
`,
        'reference/priorities.md': '# Priorities\n\np1 is highest.\n',
    },
}

const clients: Client[] = []

afterEach(async () => {
    await Promise.all(clients.splice(0).map((client) => client.close()))
})

async function connect(register: (server: McpServer) => void): Promise<SkillsClient> {
    const server = new McpServer({ name: 'notes', version: '1.0.0' })
    register(server)
    const client = new Client({ name: 'test', version: '1.0.0' })
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)])
    clients.push(client)
    return new SkillsClient(client)
}

describe('createSkillsRegistrar', () => {
    it('serves each skill and its files, checked against the listing', async () => {
        const skills = await connect(createSkillsRegistrar([planMyDay]))

        const { skills: entries } = await skills.list()
        const [entry] = entries
        if (!entry) throw new Error('No skill listed')
        const manifest = await skills.read(entry)
        const reference = await skills.read(entry, 'skill://plan-my-day/reference/priorities.md')

        expect(skills.supported).toBe(true)
        expect(entries.map((listed) => listed.frontmatter)).toEqual([
            {
                name: 'plan-my-day',
                description: "Plan the user's day. Use when they ask what to work on today.",
            },
        ])
        expect(manifest).toMatchObject({ verified: true, text: planMyDay.files['SKILL.md'] })
        expect(reference).toMatchObject({
            verified: true,
            text: planMyDay.files['reference/priorities.md'],
        })
    })

    // The HTTP transport builds a server per request, so one registrar serves them all.
    it('serves the same skills on every server it is given', async () => {
        const register = createSkillsRegistrar([planMyDay])

        const first = await connect(register)
        const second = await connect(register)

        for (const skills of [first, second]) {
            const { skills: entries } = await skills.list()
            expect(entries.map((entry) => entry.frontmatter.name)).toEqual(['plan-my-day'])
        }
    })

    it('serves the skills with a cache hint too', async () => {
        const skills = await connect(
            createSkillsRegistrar([planMyDay], {
                cacheHint: { ttlMs: 3_600_000, cacheScope: 'private' },
            }),
        )

        const { skills: entries } = await skills.list()
        const [entry] = entries
        if (!entry) throw new Error('No skill listed')

        expect(await skills.read(entry)).toMatchObject({ verified: true })
    })

    it('refuses two skills with one name', () => {
        expect(() => createSkillsRegistrar([planMyDay, { ...planMyDay }])).toThrow(
            'Skill names must be unique; repeated: plan-my-day',
        )
    })
})
