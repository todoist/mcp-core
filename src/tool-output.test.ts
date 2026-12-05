import type { ContentBlock, StandardSchemaV1 } from '@modelcontextprotocol/server'
import { describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { getErrorOutput, getToolOutput } from './tool-output.js'

describe('getToolOutput', () => {
    it('sends the structured payload as JSON first and the summary last', () => {
        const structuredContent = { tasks: [{ id: '1', title: 'Buy milk' }], totalCount: 1 }

        expect(getToolOutput({ textContent: 'Found 1 task.', structuredContent })).toEqual({
            content: [
                { type: 'text', text: '{"tasks":[{"id":"1","title":"Buy milk"}],"totalCount":1}' },
                { type: 'text', text: 'Found 1 task.' },
            ],
            structuredContent,
        })
    })

    it("puts the tool's own content items ahead of the JSON and the summary", () => {
        const image: ContentBlock = { type: 'image', data: 'aGVsbG8=', mimeType: 'image/png' }

        expect(
            getToolOutput({
                textContent: 'Attachment: photo.png',
                structuredContent: { fileName: 'photo.png' },
                contentItems: [image],
            }).content,
        ).toEqual([
            image,
            { type: 'text', text: '{"fileName":"photo.png"}' },
            { type: 'text', text: 'Attachment: photo.png' },
        ])
    })

    it('leaves the JSON block out when structuredContentAsText is false', () => {
        expect(
            getToolOutput(
                { textContent: 'No tasks.', structuredContent: { tasks: [] } },
                { structuredContentAsText: false },
            ),
        ).toEqual({
            content: [{ type: 'text', text: 'No tasks.' }],
            structuredContent: { tasks: [] },
        })
    })

    it('strips nulls and empty objects from both the payload and its JSON copy', () => {
        const output = getToolOutput({
            structuredContent: { id: '1', dueDate: null, extra: {}, labels: [] },
        })

        expect(output).toEqual({
            content: [{ type: 'text', text: '{"id":"1","labels":[]}' }],
            structuredContent: { id: '1', labels: [] },
        })
    })

    it('passes verbatim keys through unstripped', () => {
        const output = getToolOutput(
            { structuredContent: { draft: { manifest: { exitOn: {}, step: null } } } },
            { verbatimKeys: ['manifest'] },
        )

        expect(output.structuredContent).toEqual({
            draft: { manifest: { exitOn: {}, step: null } },
        })
    })

    describe('with an output schema', () => {
        const outputSchema = z.object({ id: z.string(), tag: z.string().optional() })

        it('keeps only the declared fields, in the payload and its JSON copy', () => {
            const output = getToolOutput(
                { structuredContent: { id: '1', createdAt: '2026-12-05' } },
                { outputSchema },
            )

            expect(output).toEqual({
                content: [{ type: 'text', text: '{"id":"1"}' }],
                structuredContent: { id: '1' },
            })
        })

        it('strips nulls first, so a null optional field does not stop the narrowing', () => {
            const output = getToolOutput(
                { structuredContent: { id: '1', tag: null, createdAt: '2026-12-05' } },
                { outputSchema },
            )

            expect(output.structuredContent).toEqual({ id: '1' })
        })

        it("sends a payload that doesn't match the schema unchanged, for the SDK to report", () => {
            const structuredContent = { id: 1, createdAt: '2026-12-05' }

            expect(
                getToolOutput({ structuredContent }, { outputSchema }).structuredContent,
            ).toEqual(structuredContent)
        })

        it('sends the payload unchanged when the schema can only check it asynchronously', async () => {
            // A bare Standard Schema rather than Zod: Zod's own synchronous attempt at an async
            // refinement leaves a promise of its own behind, which would hide this one.
            const asyncSchema: StandardSchemaV1<Record<string, unknown>> = {
                '~standard': {
                    version: 1,
                    vendor: 'test',
                    validate: () => Promise.reject(new Error('lookup failed')),
                },
            }
            const unhandled = vi.fn()
            process.on('unhandledRejection', unhandled)
            try {
                const structuredContent = { id: '1', createdAt: '2026-12-05' }

                expect(
                    getToolOutput({ structuredContent }, { outputSchema: asyncSchema })
                        .structuredContent,
                ).toEqual(structuredContent)
                // Unhandled rejections are reported once the microtask queue has drained.
                await new Promise((resolve) => setTimeout(resolve, 0))
                expect(unhandled).not.toHaveBeenCalled()
            } finally {
                process.off('unhandledRejection', unhandled)
            }
        })
    })

    it('sends prose alone, with no structuredContent key, when the tool returns no payload', () => {
        const output = getToolOutput({ textContent: 'Done.' })

        expect(output).toEqual({ content: [{ type: 'text', text: 'Done.' }] })
        expect(Object.hasOwn(output, 'structuredContent')).toBe(false)
    })

    it('still sends a content array when the tool returns nothing', () => {
        expect(getToolOutput({})).toEqual({ content: [] })
    })
})

describe('getErrorOutput', () => {
    it('returns the message as an error result', () => {
        expect(getErrorOutput('Project not found.')).toEqual({
            content: [{ type: 'text', text: 'Project not found.' }],
            isError: true,
        })
    })
})
