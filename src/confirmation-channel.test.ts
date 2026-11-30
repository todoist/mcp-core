import { subscribe, unsubscribe } from 'node:diagnostics_channel'
import { describe, expect, it } from 'vitest'
import { CONFIRMATION_CHANNEL, publishConfirmation } from './confirmation-channel.js'

describe('publishConfirmation', () => {
    it('publishes on the named channel, where any copy of the package can hear it', () => {
        const heard: unknown[] = []
        const onMessage = (message: unknown) => heard.push(message)
        subscribe(CONFIRMATION_CHANNEL, onMessage)
        try {
            publishConfirmation({
                server: 'Notes',
                tool: 'delete-note',
                kind: 'settled',
                outcome: 'declined',
            })
        } finally {
            unsubscribe(CONFIRMATION_CHANNEL, onMessage)
        }

        expect(CONFIRMATION_CHANNEL).toBe('@todoist/mcp-core:confirmation')
        expect(heard).toEqual([
            { server: 'Notes', tool: 'delete-note', kind: 'settled', outcome: 'declined' },
        ])
    })
})
