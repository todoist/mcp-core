import { channel } from 'node:diagnostics_channel'
import type { SettledOutcome } from './tool.js'

/**
 * The diagnostics channel every copy of this package publishes confirmations on. Channels are
 * looked up by name across the process, so a host that installs several servers, each with its
 * own copy of this package, hears all of them through one subscription.
 */
export const CONFIRMATION_CHANNEL = '@todoist/mcp-core:confirmation'

/**
 * One confirmation event, for a host to count. Carries only bounded values (the server's title
 * prefix, the tool name, an outcome or a lookup subject), never arguments, IDs or error text.
 * Copies of this package at different versions publish on the same channel, so fields are only
 * ever added to it.
 */
export type ConfirmationMessage = {
    /** The registrar's `titlePrefix`, such as "Todoist". */
    server: string
    tool: string
} & ({ kind: 'settled'; outcome: SettledOutcome } | { kind: 'lookup-failed'; subject: string })

const confirmationChannel = channel(CONFIRMATION_CHANNEL)

export function publishConfirmation(message: ConfirmationMessage): void {
    if (confirmationChannel.hasSubscribers) confirmationChannel.publish(message)
}
