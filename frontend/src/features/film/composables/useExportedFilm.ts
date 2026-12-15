import { onBeforeUnmount, shallowRef, watch, type Ref } from 'vue'

import { disposeExportedBlob, downloadBlob } from '@/lib/download'

import { FilmExportError } from '../utils/filmExport'

/**
 * Keeps the last shared film available for VeloCut while its editor is open.
 *
 * @param canUseVelocut - Whether the editor can send its film to VeloCut.
 * @returns The current film and the actions to download or clear it.
 * @throws Never during setup.
 */
export function useExportedFilm(canUseVelocut: Ref<boolean>) {
  const exportedFilm = shallowRef<{ blob: Blob; filename: string } | null>(null)

  function clearExportedFilm() {
    void disposeExportedBlob(exportedFilm.value?.blob)
    exportedFilm.value = null
  }

  watch(canUseVelocut, (available) => {
    if (!available) clearExportedFilm()
  })
  onBeforeUnmount(clearExportedFilm)

  async function downloadFilm(blob: Blob, filename: string, signal: AbortSignal) {
    clearExportedFilm()
    try {
      if (signal.aborted) throw new FilmExportError('aborted')
      await downloadBlob(blob, filename)
      if (signal.aborted) throw new FilmExportError('aborted')
      if (canUseVelocut.value) exportedFilm.value = { blob, filename }
    } finally {
      if (!exportedFilm.value) await disposeExportedBlob(blob)
    }
  }

  return { exportedFilm, clearExportedFilm, downloadFilm }
}
