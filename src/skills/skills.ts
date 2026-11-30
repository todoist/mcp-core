import type { McpServer } from '@modelcontextprotocol/server'
import {
    type Skill,
    type SkillSource,
    type SkillsOptions,
    SkillsExtension,
    skillEntry,
} from '@modelcontextprotocol/server/ext/skills'

/**
 * A skill served over MCP (the `io.modelcontextprotocol/skills` extension): instructions a client
 * loads into the model's context only when a task calls for them, so a workflow can be spelled out
 * in full without adding to every request.
 */
export type McpSkill = {
    /** The skill's folder name. Must equal the `name` in its `SKILL.md` frontmatter. */
    name: string
    /**
     * The skill's files, keyed by their path inside the skill's folder. `SKILL.md` starts with
     * YAML frontmatter carrying `name` and `description`: the description is all a model sees
     * until it loads the skill, so it says what the skill does and when to reach for it. Bold is
     * reserved for tool names (`**find-tasks**`), which `describeServedSkills` checks against the
     * tools the server advertises.
     */
    files: { 'SKILL.md': string } & Record<string, string>
}

export type SkillsRegistrarOptions = {
    /**
     * How long a client may keep `skills/list`, `skills/get` and the files (2026-07-28). Skills
     * served from code change only with a deploy, so a server usually passes the same hint as its
     * other catalogues. Default: not cached.
     */
    cacheHint?: SkillsOptions['cacheHint']
}

const SKILL_BASE_URI = 'skill://'

/**
 * Returns a function that serves `skills` on a server: the `skills/list` and `skills/get` methods,
 * a `skill://` resource template for the files, and the extension in the server's capabilities.
 * Clients that do not declare the extension never ask for them. Call it before the server
 * connects.
 *
 * Build one per process, not per server: the listing carries a digest and size of every file,
 * which a client checks each file it reads against, and those are hashed once, on first use.
 */
export function createSkillsRegistrar(
    skills: readonly McpSkill[],
    { cacheHint }: SkillsRegistrarOptions = {},
): (server: McpServer) => void {
    const repeated = skills
        .map((skill) => skill.name)
        .filter((name, index, names) => names.indexOf(name) !== index)
    if (repeated.length > 0) {
        // Two skills at one URI would list twice and serve one's files under the other's name.
        throw new Error(
            `Skill names must be unique; repeated: ${[...new Set(repeated)].join(', ')}`,
        )
    }

    const files = new Map<string, string>(
        skills.flatMap((skill) =>
            Object.entries(skill.files).map(
                ([path, text]) => [`${SKILL_BASE_URI}${skill.name}/${path}`, text] as const,
            ),
        ),
    )

    let entries: Promise<Skill[]> | undefined
    const loadEntries = () => {
        entries ??= Promise.all(
            skills.map((skill) => skillEntry(skill.name, skill.files, { baseUri: SKILL_BASE_URI })),
        )
        return entries
    }

    const source: SkillSource = {
        async list() {
            return { skills: await loadEntries() }
        },
        async get(uri) {
            return (await loadEntries()).find((skill) => skill.uri === uri)
        },
        async read(uri) {
            const text = files.get(uri)
            return text === undefined ? undefined : { text, mimeType: 'text/markdown' }
        },
    }

    const extension = new SkillsExtension({
        source,
        baseUri: SKILL_BASE_URI,
        ...(cacheHint ? { cacheHint } : {}),
    })
    return (server) => {
        extension.attach(server)
    }
}
