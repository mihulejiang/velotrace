import { describe, expect, it } from 'vitest'

import { localizeDemoBody } from '../install'

const recorded = JSON.stringify({
  records: [
    { name: '温榆河绿道长距离', city: '北京' },
    { name: '温榆河绿道', notes: '温榆河绿道 at dawn' },
  ],
  user: { name: '骑手' },
})

describe('localizeDemoBody', () => {
  it('serves English names to a visitor with a non-Chinese interface', () => {
    expect(JSON.parse(localizeDemoBody(recorded, 'en'))).toEqual({
      records: [
        { name: 'Wenyu River Greenway Long Ride', city: 'Beijing' },
        { name: 'Wenyu River Greenway', notes: '温榆河绿道 at dawn' },
      ],
      user: { name: 'Rider' },
    })
  })

  it('keeps the recorded names for a Chinese interface', () => {
    expect(localizeDemoBody(recorded, 'zh-Hans')).toBe(recorded)
    expect(localizeDemoBody(recorded, 'zh-Hant')).toBe(recorded)
  })
})
