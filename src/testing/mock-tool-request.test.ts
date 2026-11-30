import { describe, expect, it, vi } from 'vitest'
import type { QuestionContext } from '../tool.js'
import { createMockToolRequest } from './mock-tool-request.js'

class GoneError extends Error {}

/** A question whose message names the item when the lookup succeeds, else gives its ID. */
function askToDelete(getName: () => Promise<string>) {
    return {
        key: 'delete',
        message: async ({ lookUp }: QuestionContext) => {
            const name = await lookUp('item', getName, {
                fatal: (error) => error instanceof GoneError,
            })
            return `Delete ${name ? `"${name}"` : 'item i1'}?`
        },
    }
}

describe('createMockToolRequest', () => {
    it('builds and records the question when asking', async () => {
        const request = createMockToolRequest('asking')

        const confirmation = await request.confirm(askToDelete(async () => 'Groceries'))

        expect(confirmation).toEqual({
            status: 'asking',
            result: { inputRequired: expect.anything() },
        })
        expect(request.questions).toEqual([{ key: 'delete', message: 'Delete "Groceries"?' }])
        expect(request.lookupFailures).toEqual([])
    })

    it('falls back from a failed lookup, and records it', async () => {
        const request = createMockToolRequest('asking')
        const error = new Error('Service unavailable')

        await request.confirm(
            askToDelete(async () => {
                throw error
            }),
        )

        expect(request.questions).toEqual([{ key: 'delete', message: 'Delete item i1?' }])
        expect(request.lookupFailures).toEqual([{ key: 'delete', subject: 'item', error }])
    })

    it('throws an error the lookup marks fatal', async () => {
        const request = createMockToolRequest('asking')

        await expect(
            request.confirm(
                askToDelete(async () => {
                    throw new GoneError('Item i1 is gone')
                }),
            ),
        ).rejects.toThrow('Item i1 is gone')
        expect(request.lookupFailures).toEqual([])
    })

    it.each(['confirmed', 'declined', 'unavailable'] as const)(
        'settles as %s without building the message',
        async (status) => {
            const request = createMockToolRequest(status)
            const getName = vi.fn(async () => 'Groceries')

            const confirmation = await request.confirm(askToDelete(getName))

            expect(confirmation).toEqual({ status })
            expect(getName).not.toHaveBeenCalled()
            expect(request.questions).toEqual([])
        },
    )

    it.each([
        ['confirmed', 'confirmed'],
        ['declined', 'declined'],
        ['unavailable', undefined],
        ['asking', undefined],
    ] as const)('answers %s as %s', (status, answer) => {
        expect(createMockToolRequest(status).answer('delete')).toBe(answer)
    })
})
