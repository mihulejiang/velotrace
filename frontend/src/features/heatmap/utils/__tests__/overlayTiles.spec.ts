import { describe, expect, it } from 'vitest'
import { overlayTemplate } from '../overlayTiles'

describe('XYZ tile address', () => {
  it('preserves placeholders and resolves a same-origin path', () => {
    const path = '/rides/{z}/{x}/{y}.png'
    expect(overlayTemplate('  ' + path + ' ')).toBe(location.origin + path)
    for (const host of ['https://tiles.example.org', 'http://127.0.0.1:8123']) {
      expect(overlayTemplate(host + path)).toBe(host + path)
    }
  })
  it.each([
    'https://tiles.example.org/{z}/{y}.png',
    'https://tiles.example.org/{z}/{x}/{y}/{unknown}',
    'https://{x}.example.org/{z}/{y}',
    'http://example.org/{z}/{x}/{y}',
    '//example.org/{z}/{x}/{y}',
    'https://account:password@example.org/{z}/{x}/{y}',
    'https://example.org/{z}/{x}#{y}',
    'javascript:alert(1)//{z}/{x}/{y}',
    '/tiles/{z}/{x}/../{y}',
  ])('rejects %s', (url) => {
    expect(overlayTemplate(url)).toBeNull()
  })
})
