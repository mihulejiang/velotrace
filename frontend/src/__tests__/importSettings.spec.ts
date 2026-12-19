import { mount } from '@vue/test-utils'
import { ref } from 'vue'
import { afterEach, expect, it, vi } from 'vitest'
import i18n from '@/i18n'
import ImportSettingsView from '@/features/import/views/ImportSettingsView.vue'

vi.mock('@/features/import/composables/useImport', () => {
  const mutation = () => ({ isPending: ref(false) })
  return {
    useBulkImportFromFolderMutation: mutation,
    useBulkImportJob: () => ref(null),
    useImportStravaBikesMutation: mutation,
    useImportStravaShoesMutation: mutation,
  }
})
vi.mock('@/composables/useToasts', () => ({ useToasts: () => ({}) }))
afterEach(() => vi.unstubAllEnvs())
it.each([true, false])(
  'keeps CSV and only offers server folders when available (mobile %s)',
  (mobile) => {
    vi.stubEnv('VITE_LOCAL_MOBILE', String(mobile))
    const wrapper = mount(ImportSettingsView, { global: { plugins: [i18n] } })
    expect(wrapper.find('input[accept*="zip"]').exists()).toBe(false)
    expect(wrapper.find('input[accept*="csv"]').exists()).toBe(true)
    expect(wrapper.text().includes(i18n.global.t('settings.import.bulk.folderButton'))).toBe(
      !mobile,
    )
    expect(wrapper.text().includes(i18n.global.t('settings.import.strava.activitiesFolder'))).toBe(
      !mobile,
    )
    wrapper.unmount()
  },
)
