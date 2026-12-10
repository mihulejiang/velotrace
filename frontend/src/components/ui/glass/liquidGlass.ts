import { isNativeShell } from '@/composables/useTheme'

/**
 * Liquid-glass refraction: an SVG displacement filter used as a CSS
 * `backdrop-filter`, which bends what is behind a glass element near its edges
 * like a convex lens. Only Chromium renders an SVG filter in `backdrop-filter`
 * (Safari drops it, Firefox ignores it), so the effect is opted into with a
 * class on `<html>` and every other browser keeps the plain frosted glass.
 */

/** Id of the SVG filter element the CSS references. */
export const LIQUID_FILTER_ID = 'liquid-lens'
/** Class on `<html>` that switches `.glass-liquid` elements to the refracting filter. */
export const LIQUID_CLASS = 'liquid-glass'

/**
 * Displacement map: red shifts pixels horizontally, green vertically, 50 % is
 * no shift. Both ramp from full to neutral over a thin band at each edge, so
 * only the rim refracts and the centre (where the text is) stays undistorted.
 */
const MAP_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" preserveAspectRatio="none">
<defs>
<linearGradient id="h" x1="0" x2="1" y1="0" y2="0">
<stop offset="0" stop-color="rgb(255,0,0)"/><stop offset="0.03" stop-color="rgb(208,0,0)"/>
<stop offset="0.07" stop-color="rgb(128,0,0)"/><stop offset="0.93" stop-color="rgb(128,0,0)"/>
<stop offset="0.97" stop-color="rgb(48,0,0)"/><stop offset="1" stop-color="rgb(0,0,0)"/>
</linearGradient>
<linearGradient id="v" x1="0" x2="0" y1="0" y2="1">
<stop offset="0" stop-color="rgb(0,255,0)"/><stop offset="0.12" stop-color="rgb(0,208,0)"/>
<stop offset="0.28" stop-color="rgb(0,128,0)"/><stop offset="0.72" stop-color="rgb(0,128,0)"/>
<stop offset="0.88" stop-color="rgb(0,48,0)"/><stop offset="1" stop-color="rgb(0,0,0)"/>
</linearGradient>
</defs>
<rect width="100" height="100" fill="url(#h)"/>
<rect width="100" height="100" fill="url(#v)" style="mix-blend-mode:screen"/>
</svg>`

/** The displacement map as a data URI for `<feImage>`. */
export const LIQUID_MAP_URI = `data:image/svg+xml,${encodeURIComponent(MAP_SVG)}`

/**
 * Whether this browser renders an SVG filter inside `backdrop-filter`. Safari
 * and Firefox parse the value but draw nothing, so support is decided by engine,
 * not by `CSS.supports` alone.
 */
export function supportsLiquidGlass(env: {
  supports: (property: string, value: string) => boolean
  brands: readonly string[]
  reducedTransparency: boolean
  nativeShell?: boolean
}): boolean {
  if (env.nativeShell || env.reducedTransparency) return false
  if (!env.supports('backdrop-filter', `url(#${LIQUID_FILTER_ID})`)) return false
  return env.brands.some((brand) => /Chromium|Google Chrome|Microsoft Edge/i.test(brand))
}

/** Turns the refracting glass on for this document when the browser can draw it. */
export function enableLiquidGlass(doc: Document = document): boolean {
  const nav = navigator as Navigator & { userAgentData?: { brands?: { brand: string }[] } }
  const enabled = supportsLiquidGlass({
    supports: (p, v) => typeof CSS !== 'undefined' && CSS.supports(p, v),
    brands: nav.userAgentData?.brands?.map((b) => b.brand) ?? [],
    reducedTransparency:
      window.matchMedia?.('(prefers-reduced-transparency: reduce)').matches ?? false,
    nativeShell: isNativeShell(),
  })
  doc.documentElement.classList.toggle(LIQUID_CLASS, enabled)
  return enabled
}
