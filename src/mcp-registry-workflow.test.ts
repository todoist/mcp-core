import { spawnSync } from 'node:child_process'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { parse } from 'yaml'

// The MCP server repositories call this workflow to publish their MCP Registry listing. These tests
// run its shell steps the way the runner does, with the step's `env` resolved from the inputs.

type Step = { name?: string; uses?: string; env?: Record<string, string>; run?: string }
type Workflow = {
    on: { workflow_call: { inputs: Record<string, { default?: string }> } }
    jobs: { publish: { steps: Step[] } }
}

const workflow = parse(
    readFileSync(
        resolve(import.meta.dirname, '../.github/workflows/publish-mcp-registry.yml'),
        'utf8',
    ),
) as Workflow
const { steps } = workflow.jobs.publish

const CHECK_TAG = 'Check the tag is on main'
const SET_VERSION = 'Set the listing version from the tag'
const SIGN_IN = 'Sign in for the listing namespace'

// The version step runs jq, which GitHub's Ubuntu runners have, so CI always runs its tests. They
// skip on a machine without jq rather than fail as if the workflow were broken.
const HAS_JQ = spawnSync('jq', ['--version']).status === 0

const dirs: string[] = []
afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

const LISTING = {
    name: 'com.example/mcp',
    title: 'Example',
    description: 'Example MCP server.',
    version: '0.0.0-development',
    remotes: [{ type: 'streamable-http', url: 'https://mcp.example.com/mcp' }],
}

type RunOptions = {
    inputs?: Record<string, string>
    secrets?: Record<string, string>
    files?: Record<string, string>
}

/** Runs one step in a fresh directory, as `shell: bash` does, and returns its output and the directory. */
function runStep(name: string, { inputs = {}, secrets = {}, files = {} }: RunOptions = {}) {
    const step = steps.find((candidate) => candidate.name === name)
    if (!step?.run) throw new Error(`No step named "${name}" with a script`)

    const values: Record<string, Record<string, string>> = {
        inputs: {
            ...Object.fromEntries(
                Object.entries(workflow.on.workflow_call.inputs).map(([key, input]) => [
                    key,
                    input.default ?? '',
                ]),
            ),
            ...inputs,
        },
        // An unset secret reaches a workflow as an empty string.
        secrets,
        github: { token: 'gh-token' },
    }
    const env = Object.fromEntries(
        Object.entries(step.env ?? {}).map(([key, value]) => {
            const match = /^\$\{\{\s*(inputs|secrets|github)\.([\w-]+)\s*\}\}$/.exec(value)
            if (!match) {
                if (value.includes('${{')) throw new Error(`Unsupported expression: ${value}`)
                return [key, value]
            }
            const [, context = '', field = ''] = match
            return [key, values[context]?.[field] ?? '']
        }),
    )

    const dir = mkdtempSync(join(tmpdir(), 'mcp-registry-'))
    dirs.push(dir)
    for (const [path, content] of Object.entries(files)) {
        mkdirSync(dirname(join(dir, path)), { recursive: true })
        writeFileSync(join(dir, path), content)
        if (content.startsWith('#!')) chmodSync(join(dir, path), 0o755)
    }
    // Fake commands written to the directory come first on PATH. GITHUB_REPOSITORY is set on every
    // runner.
    const result = spawnSync('bash', ['--noprofile', '--norc', '-eo', 'pipefail', '-c', step.run], {
        cwd: dir,
        encoding: 'utf8',
        env: {
            PATH: `${dir}:${process.env.PATH}`,
            GITHUB_REPOSITORY: 'example/mcp-server',
            ...env,
        },
    })
    return { ...result, dir }
}

// Records how it was called instead of reaching the registry.
const FAKE_PUBLISHER = '#!/usr/bin/env bash\necho "$* key=$MCP_PRIVATE_KEY" > publisher-call\n'

// The checkout leaves the tagged commit at HEAD.
const FAKE_GIT = '#!/usr/bin/env bash\necho 0a1b2c3d\n'
// Records the API call and answers with the compare status the test wrote.
const FAKE_GH = '#!/usr/bin/env bash\necho "$* token=$GH_TOKEN" > gh-call\ncat compare-status\n'

describe('publish-mcp-registry workflow', () => {
    // GitHub's compare status says where main stands relative to the tagged commit.
    it.each([['identical'], ['ahead']])(
        'accepts a tag whose commit is on main (main is %s)',
        (compareStatus) => {
            const { status, dir } = runStep(CHECK_TAG, {
                inputs: { tag: 'v1.2.3' },
                files: { git: FAKE_GIT, gh: FAKE_GH, 'compare-status': compareStatus },
            })

            expect(status).toBe(0)
            expect(readFileSync(join(dir, 'gh-call'), 'utf8')).toBe(
                'api repos/example/mcp-server/compare/0a1b2c3d...main --jq .status token=gh-token\n',
            )
        },
    )

    // The run is on main, but the tag can point at a commit nobody merged, with a listing nobody
    // reviewed.
    it.each([['behind'], ['diverged']])(
        'refuses a tag whose commit is not on main (main is %s)',
        (compareStatus) => {
            const { status, stdout } = runStep(CHECK_TAG, {
                inputs: { tag: 'v1.2.3' },
                files: { git: FAKE_GIT, gh: FAKE_GH, 'compare-status': compareStatus },
            })

            expect(status).toBe(1)
            expect(stdout).toContain(
                '::error::Tag v1.2.3 points at 0a1b2c3d, which is not on main. Only a release tagged on main can be published.',
            )
        },
    )

    it.runIf(HAS_JQ)('publishes the listing as the version the release tag names', () => {
        const { status, dir } = runStep(SET_VERSION, {
            inputs: {
                name: 'com.example/mcp',
                tag: '@example/mcp-v1.2.3',
                'tag-prefix': '@example/mcp-v',
                'server-json': 'apps/mcp/server.json',
            },
            files: { 'apps/mcp/server.json': JSON.stringify(LISTING, null, 4) },
        })

        expect(status).toBe(0)
        expect(JSON.parse(readFileSync(join(dir, 'apps/mcp/server.json'), 'utf8'))).toEqual({
            ...LISTING,
            version: '1.2.3',
        })
    })

    it.runIf(HAS_JQ).each([
        [
            'a listing with another name',
            { name: 'com.example/other', tag: 'v1.2.3' },
            '::error file=server.json::server.json names the listing com.example/mcp, not com.example/other.',
        ],
        [
            'a tag without the prefix',
            { name: 'com.example/mcp', tag: 'release-1.2.3' },
            '::error::Tag release-1.2.3 is not v followed by a version.',
        ],
        [
            'a tag that names no version',
            { name: 'com.example/mcp', tag: 'vnext' },
            '::error::Tag vnext is not v followed by a version.',
        ],
    ])('refuses %s and leaves the listing alone', (_case, inputs, error) => {
        const listing = JSON.stringify(LISTING, null, 4)
        const { status, stdout, dir } = runStep(SET_VERSION, {
            inputs,
            files: { 'server.json': listing },
        })

        expect(status).toBe(1)
        expect(stdout).toContain(error)
        expect(readFileSync(join(dir, 'server.json'), 'utf8')).toBe(listing)
    })

    it.each([
        ['Validate the listing', 'validate apps/mcp/server.json'],
        // Retrying a release that was already published must succeed.
        ['Publish', 'publish --skip-existing apps/mcp/server.json'],
    ])('%s runs mcp-publisher on the listing the caller named, without the key', (name, call) => {
        const { status, dir } = runStep(name, {
            inputs: { 'server-json': 'apps/mcp/server.json' },
            secrets: { MCP_PRIVATE_KEY: 'abc123' },
            files: { 'mcp-publisher': FAKE_PUBLISHER },
        })

        expect(status).toBe(0)
        expect(readFileSync(join(dir, 'publisher-call'), 'utf8')).toBe(`${call} key=\n`)
    })

    it('signs in for the domain the namespace reverses to', () => {
        const { status, dir } = runStep(SIGN_IN, {
            inputs: { name: 'com.example.ai/mcp' },
            secrets: { MCP_PRIVATE_KEY: 'abc123' },
            files: { 'mcp-publisher': FAKE_PUBLISHER },
        })

        expect(status).toBe(0)
        expect(readFileSync(join(dir, 'publisher-call'), 'utf8')).toBe(
            'login dns --algorithm ecdsap384 --domain ai.example.com key=abc123\n',
        )
    })

    it('stops before signing in when the key is missing', () => {
        const { status, stdout, dir } = runStep(SIGN_IN, {
            inputs: { name: 'com.example/mcp' },
            files: { 'mcp-publisher': FAKE_PUBLISHER },
        })

        expect(status).toBe(1)
        expect(stdout).toContain(
            "::error::MCP_PRIVATE_KEY is empty. Store it in this repository's mcp-registry environment, and pass it to this workflow by name.",
        )
        expect(() => readFileSync(join(dir, 'publisher-call'))).toThrow()
    })

    it('hands the signing key to the sign-in step alone', () => {
        const job = workflow.jobs.publish
        const outsideSteps = { ...workflow, jobs: { publish: { ...job, steps: [] } } }
        const readers = [
            ...(JSON.stringify(outsideSteps).includes('secrets.') ? ['the workflow or job'] : []),
            ...steps
                .filter((step) => JSON.stringify(step).includes('secrets.'))
                .map((step) => step.name ?? step.uses),
        ]

        expect(readers).toEqual([SIGN_IN])
    })
})
