import { useRouter } from 'vue-router'

/**
 * Pop a matching history entry so the original scroll position and focus survive.
 * The link's replace navigation handles direct visits and different ride selections.
 * @returns A capture handler for the editor's back link.
 */
export function useCreationBack() {
  const router = useRouter()
  return (event: MouseEvent) => {
    const link = event.currentTarget as HTMLAnchorElement
    if (
      event.defaultPrevented ||
      event.button !== 0 ||
      event.metaKey ||
      event.altKey ||
      event.ctrlKey ||
      event.shiftKey ||
      link.target === '_blank'
    )
      return
    const previous = window.history.state?.back
    if (typeof previous !== 'string' || router.resolve(previous).href !== link.getAttribute('href'))
      return
    event.preventDefault()
    router.back()
  }
}
