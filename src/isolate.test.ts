import { afterEach, beforeEach, describe, expect, it, type MockInstance, vi } from 'vitest'
import { describeError, runIsolated } from './isolate.js'

describe('runIsolated', () => {
    let consoleError: MockInstance<typeof console.error>
    const noted = () => consoleError.mock.calls.map(([line]) => JSON.parse(String(line)))

    beforeEach(() => {
        consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    })

    afterEach(() => {
        consoleError.mockRestore()
    })

    it('runs the callback', () => {
        const callback = vi.fn()

        runIsolated('stage', callback)

        expect(callback).toHaveBeenCalledTimes(1)
        expect(noted()).toEqual([])
    })

    it('notes a throw instead of passing it on', () => {
        expect(() =>
            runIsolated('stage', () => {
                throw new Error('Broke')
            }),
        ).not.toThrow()
        expect(noted()).toEqual([
            {
                level: 'warn',
                message: 'MCP confirmation reporting failed',
                stage: 'stage',
                error: 'Broke',
            },
        ])
    })

    it('handles a rejected promise, so it is never unhandled', async () => {
        runIsolated('stage', async () => Promise.reject(new Error('Broke later')))
        await new Promise((resolve) => setImmediate(resolve))

        expect(noted()).toEqual([expect.objectContaining({ error: 'Broke later' })])
    })
})

describe('describeError', () => {
    it('lists the reason of each error an AggregateError holds', () => {
        expect(describeError(new AggregateError([new Error('A'), 'B']))).toBe('A; B')
    })
})
