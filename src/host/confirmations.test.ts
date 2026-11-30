import { describe, expect, it } from 'vitest'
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

    // diagnostics_channel would rethrow it as an uncaught exception, taking the process down.
    it('swallows what the listener throws', () => {
        const stop = subscribeToConfirmations(() => {
            throw new Error('Counter broke')
        })
        try {
            expect(() => publishConfirmation(declined)).not.toThrow()
        } finally {
            stop()
        }
    })
})
