import { inputRequired } from '@modelcontextprotocol/server'
import { createQuestionContext } from '../tool-request.js'
import type { Confirmation, ToolRequest } from '../tool.js'

/** A {@link createMockToolRequest} request, with what the tool did with it. */
export type MockToolRequest = ToolRequest & {
    /** Each question the tool asked, with its message built. */
    questions: { key: string; message: string }[]
    /** Each lookup for a question's wording that failed, which the question fell back from. */
    lookupFailures: { key: string; subject: string; error: unknown }[]
}

/**
 * A `ToolRequest` whose questions all settle as `status`, standing in for the MCP call a tool
 * serves when its `execute` is called directly in a test. `answer` returns the status when it is
 * an answer the user gave (`confirmed` or `declined`).
 *
 * With `asking`, `confirm` builds each message as the real request does, `lookUp` included, and
 * records it in `questions`; a failed lookup is recorded in `lookupFailures` and resolves to
 * `undefined`, unless its `fatal` accepts the error. With any other status no message is built,
 * as on the call that carries the answer or from a client that cannot ask.
 */
export function createMockToolRequest(status: Confirmation['status']): MockToolRequest {
    const questions: MockToolRequest['questions'] = []
    const lookupFailures: MockToolRequest['lookupFailures'] = []

    return {
        questions,
        lookupFailures,
        answer: () => (status === 'confirmed' || status === 'declined' ? status : undefined),
        async confirm({ key, message }) {
            if (status !== 'asking') return { status }
            questions.push({
                key,
                message:
                    typeof message === 'function'
                        ? await message(
                              createQuestionContext((subject, error) =>
                                  lookupFailures.push({ key, subject, error }),
                              ),
                          )
                        : message,
            })
            return {
                status: 'asking',
                result: { inputRequired: inputRequired({ requestState: `asking:${key}` }) },
            }
        },
    }
}
