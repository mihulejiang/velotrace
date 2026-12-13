/**
 * Resolve an authorized XYZ template without letting a tile coordinate select the host.
 *
 * @param input - Absolute URL or root-relative path entered in the layers panel.
 * @returns A MapLibre template, or null for an unsupported address.
 */
export function overlayTemplate(input: string): string | null {
  const raw = input.trim()
  if (!/^(?:https?:\/\/|\/(?!\/))/i.test(raw) || /[\\\s#]/.test(raw)) return null
  let url: URL
  try {
    url = new URL(raw, location.origin)
  } catch {
    return null
  }
  if (url.username || url.password || /[{}]/.test(url.host)) return null
  if (
    url.protocol !== 'https:' &&
    url.origin !== location.origin &&
    !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
  )
    return null

  // URL serialization escapes braces in paths. MapLibre needs literal XYZ tokens.
  const template = url.href.replace(/%7B([xyz])%7D/gi, '{$1}')
  if (/[{}]/.test(template.replace(/\{[xyz]\}/g, '')) || /%7B|%7D/i.test(template)) return null
  return ['{z}', '{x}', '{y}'].every((token) => template.includes(token)) ? template : null
}
