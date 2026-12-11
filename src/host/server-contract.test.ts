import { describe, expectTypeOf, it } from 'vitest'
import type { McpServerOptions } from './index.js'

// Types only: `npm run type-check` compiles this file, so a broken contract fails there.
describe('McpServerOptions', () => {
    it('needs only the token', () => {
        expectTypeOf({ token: 'token' }).toExtend<McpServerOptions>()
        expectTypeOf<Omit<McpServerOptions, 'token'>>().not.toExtend<McpServerOptions>()
    })

    it('lets a host say whether the tool, prompt and resource lists can change', () => {
        expectTypeOf<McpServerOptions['listChanged']>().toEqualTypeOf<boolean | undefined>()
    })
})
