import { McpServer } from '@modelcontextprotocol/server'
import { z } from 'zod'
import { createToolRegistrar } from '../register-tool.js'
import { createSkillsRegistrar, type McpSkill } from '../skills/skills.js'
import type { AnyMcpTool } from '../tool.js'
import { describeServedSkills } from './served-skills.js'

const tools: AnyMcpTool[] = [
    {
        name: 'find-notes',
        description: 'Finds notes.',
        parameters: { query: z.string() },
        annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
        execute: async () => ({}),
    },
]

const skills: McpSkill[] = [
    {
        name: 'tidy-notes',
        files: {
            'SKILL.md': `---
name: tidy-notes
description: Tidy the user's notes. Use when they ask to clean up or reorganise notes.
---

# Tidy notes

Find them with **find-notes**, then suggest which to merge.
`,
            'reference/naming.md': '# Naming\n\nShort titles, no dates.\n',
        },
    },
]

const registerSkills = createSkillsRegistrar(skills)

function createServer(): McpServer {
    const server = new McpServer(
        { name: 'fixture', version: '1.0.0' },
        { instructions: 'Use find-notes to look notes up.' },
    )
    const register = createToolRegistrar({
        titlePrefix: 'Fixture',
        createContext: () => undefined,
        formatError: String,
    })
    for (const tool of tools) register(server, tool)
    registerSkills(server)
    return server
}

describeServedSkills({ createServer, skills })
