import { describe, expect, it, vi } from 'vitest'
import { publishConfirmation } from '../confirmation-channel.js'
import { type ConfirmationMessage, subscribeToConfirmations } from './confirmations.js'

const declined: ConfirmationMessage = {
    server: 'Notes',
    tool: 'delete-note',
    kind: 'settled',
    outcome: 'declined',
}

describe('subscribeToConfirmations', () => {
    it('hears what is published until it stops listening', () => {
        const heard: ConfirmationMessage[] = []
        const stop = subscribeToConfirmations((message) => heard.push(message))

        publishConfirmation(declined)
        stop()
        publishConfirmation({ ...declined, outcome: 'confirmed' })

        expect(heard).toEqual([declined])
    })

    // diagnostics_channel would rethrow a throw as an uncaught exception, and an unhandled
    // rejection takes the process down too.
    it.each([
        [
            'throws',
            () => {
                throw new Error('Counter broke')
            },
        ],
        ['rejects', async () => Promise.reject(new Error('Counter broke'))],
    ])('notes it on stderr when the listener %s', async (_how, fail) => {
        const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined)
        const stop = subscribeToConfirmations(fail)
        try {
            expect(() => publishConfirmation(declined)).not.toThrow()
            await new Promise((resolve) => setImmediate(resolve))

            expect(consoleError.mock.calls.map(([line]) => JSON.parse(String(line)))).toEqual([
                {
                    level: 'warn',
                    message: 'MCP confirmation reporting failed',
                    stage: 'subscriber',
                    error: 'Counter broke',
                },
            ])
        } finally {
            stop()
            consoleError.mockRestore()
        }
    })
})
