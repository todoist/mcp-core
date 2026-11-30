import { subscribe, unsubscribe } from 'node:diagnostics_channel'
import { CONFIRMATION_CHANNEL, type ConfirmationMessage } from '../confirmation-channel.js'
import { runIsolated } from '../isolate.js'

/**
 * Hears every confirmation the servers in this process settle, and every lookup for a question's
 * wording that fails, to count them. Every copy of this package publishes on the same channel, so
 * one subscription covers servers built against different versions of it. Returns a function that
 * stops listening.
 *
 * The listener runs synchronously inside the tool call, so keep it to counting. A throw, or a
 * promise it returns that rejects, is noted on stderr and never reaches the call.
 */
export function subscribeToConfirmations(
    listener: (message: ConfirmationMessage) => void,
): () => void {
    // diagnostics_channel rethrows a subscriber's error as an uncaught exception, which would
    // take the process down over a counter.
    const onMessage = (message: unknown) => {
        runIsolated('subscriber', () => listener(message as ConfirmationMessage))
    }
    subscribe(CONFIRMATION_CHANNEL, onMessage)
    return () => {
        unsubscribe(CONFIRMATION_CHANNEL, onMessage)
    }
}

export { CONFIRMATION_CHANNEL, type ConfirmationMessage }
