/** An error's message, with each reason when several attempts all failed. */
export function describeError(error: unknown): string {
    if (error instanceof AggregateError) return error.errors.map(describeError).join('; ')
    return error instanceof Error ? error.message : String(error)
}

/**
 * Runs a callback whose failure must never reach the tool call, such as a counter or a log hook. A
 * throw, or a promise it returns that rejects, is noted on stderr instead, so a broken counter
 * shows up rather than silently counting nothing. An unhandled rejection would take the process
 * down under Node's default policy, so a returned promise is always handled.
 */
export function runIsolated(stage: string, callback: () => unknown): void {
    const note = (error: unknown) => {
        console.error(
            JSON.stringify({
                level: 'warn',
                message: 'MCP confirmation reporting failed',
                stage,
                error: describeError(error),
            }),
        )
    }
    try {
        const result = callback()
        if (typeof (result as PromiseLike<unknown> | undefined)?.then === 'function') {
            Promise.resolve(result).catch(note)
        }
    } catch (error) {
        note(error)
    }
}
