import { computed, onBeforeUnmount, shallowRef, watch, type Ref } from 'vue'
import { useI18n } from 'vue-i18n'

import { useToasts } from '@/composables/useToasts'
import { disposeExportedBlob, downloadBlob } from '@/lib/download'
import { getNativeLocalStoragePlugin } from '@/local/db/driver'

import type { FilmExportResult } from '../utils/filmExport'

type Film = FilmExportResult & { filename: string }

/**
 * Keeps an unshared MP4 for a native retry, or the last completed export for VeloCut.
 *
 * @param canUseVelocut - Whether the editor can send its film to VeloCut.
 * @returns The current film and the actions to download or clear it.
 * @throws Never during setup.
 */
export function useExportedFilm(canUseVelocut: Ref<boolean>) {
  const { t } = useI18n()
  const toasts = useToasts()
  const exportedFilm = shallowRef<Film | null>(null)
  const pending = shallowRef<Film | null>(null)
  const canRetryShare = computed(() => pending.value !== null)
  let revision = 0

  function clearExportedFilm() {
    revision++
    void disposeExportedBlob(pending.value?.blob)
    void disposeExportedBlob(exportedFilm.value?.blob)
    pending.value = null
    exportedFilm.value = null
  }

  watch(canUseVelocut, (available) => {
    if (!available && exportedFilm.value) clearExportedFilm()
  })
  onBeforeUnmount(clearExportedFilm)

  async function deliver(film: Film, signal: AbortSignal) {
    const version = revision
    const stale = () => signal.aborted || revision !== version
    const native = typeof getNativeLocalStoragePlugin()?.shareFile === 'function'
    try {
      if (stale()) return
      const receipt = await downloadBlob(film.blob, film.filename)
      if (stale()) return
      if (receipt?.shared === false) {
        pending.value = film
        toasts.info(t('film.export.shareCancelled'))
        return
      }
      if (canUseVelocut.value) exportedFilm.value = film
      if (receipt) toasts.info(t('app.share.handedOff'))
      if (film.incompleteFrames > 0) {
        toasts.warning(t('film.export.incomplete', { n: film.incompleteFrames }))
      } else if (!receipt) toasts.success(t('film.export.done'))
    } catch (error) {
      if (stale()) return
      if (!native) throw error
      pending.value = film
      toasts.error(t('film.export.shareFailed'))
    } finally {
      // Never remove a source file from under a share sheet that is still open.
      if (pending.value !== film && exportedFilm.value !== film) {
        await disposeExportedBlob(film.blob)
      }
    }
  }

  async function retryShare(signal: AbortSignal) {
    const film = pending.value
    if (!film) return
    pending.value = null
    await deliver(film, signal)
  }

  async function downloadFilm(result: FilmExportResult, filename: string, signal: AbortSignal) {
    clearExportedFilm()
    await deliver({ ...result, filename }, signal)
  }

  return { exportedFilm, clearExportedFilm, downloadFilm, canRetryShare, retryShare }
}
