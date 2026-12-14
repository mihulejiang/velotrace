import { describe, expect, it } from 'vitest'

import i18n, { loadLocaleMessages } from '@/i18n'

describe('loadLocaleMessages', () => {
  it('loads the fallback chain with a locale, so Traditional Chinese falls back to Simplified before English', async () => {
    await loadLocaleMessages('zh-Hant')

    expect(Object.keys(i18n.global.getLocaleMessage('zh-Hans'))).not.toHaveLength(0)
  })
})
