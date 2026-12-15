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

function matchesSource(url: URL, source: string): boolean {
  if (source === "'self'") return url.origin === location.origin
  if (source === '*' || source.toLowerCase() === url.protocol) return true
  if (!/^https?:\/\//i.test(source)) return false

  // Parse the host with URL so IPv6 brackets and default ports are normalized.
  const anyPort = source.endsWith(':*')
  let allowed: URL
  try {
    allowed = new URL(anyPort ? source.slice(0, -2) : source)
  } catch {
    return false
  }
  if (url.protocol !== allowed.protocol || (!anyPort && url.port !== allowed.port)) return false
  const hostMatches = allowed.hostname.startsWith('*.')
    ? url.hostname.endsWith(allowed.hostname.slice(1))
    : url.hostname === allowed.hostname
  if (!hostMatches) return false
  return allowed.pathname.endsWith('/')
    ? url.pathname.startsWith(allowed.pathname)
    : url.pathname === allowed.pathname
}

/**
 * Checks a validated XYZ template against the page's connect-src sources.
 *
 * @param templateUrl - Absolute tile template returned by overlayTemplate.
 * @param doc - Document containing the build's CSP meta tag.
 * @returns Whether the policy permits the tile source, or true without a connect-src directive.
 */
export function isOverlayAllowedByCsp(
  templateUrl: string,
  doc: Document | null = typeof document !== 'undefined' ? document : null,
): boolean {
  const meta = doc?.querySelector('meta[http-equiv="Content-Security-Policy"]')
  const directive = meta
    ?.getAttribute('content')
    ?.split(';')
    .map((part) => part.trim().split(/\s+/))
    .find(([name]) => name?.toLowerCase() === 'connect-src')
  if (!directive) return true

  let url: URL
  try {
    url = new URL(templateUrl.replace(/\{[xyz]\}/g, '0'))
  } catch {
    return false
  }
  return directive.slice(1).some((source) => matchesSource(url, source))
}
