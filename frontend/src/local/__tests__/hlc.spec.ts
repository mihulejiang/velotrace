import { describe, expect, it } from 'vitest'

import {
  chooseCanonicalUuid,
  compareHlc,
  HlcClock,
  mergeFieldsWithHlc,
  parseFieldClocks,
  serializeFieldClocks,
  stampFieldClocks,
} from '@/local/db/hlc'

describe('HLC clock and field-level merge', () => {
  it('generates strictly monotonic timestamps even across clock rollback', () => {
    const clock = new HlcClock('phone-1')
    const t1 = clock.tick(1_700_000_000_000)
    const t2 = clock.tick(1_700_000_000_000)
    const t3 = clock.tick(1_699_999_000_000) // wall clock jumped backward
    const t4 = clock.tick(1_700_000_000_500)

    expect(t1).toEqual({ pt: 1_700_000_000_000, c: 0, d: 'phone-1' })
    expect(t2).toEqual({ pt: 1_700_000_000_000, c: 1, d: 'phone-1' })
    expect(t3).toEqual({ pt: 1_700_000_000_000, c: 2, d: 'phone-1' })
    expect(t4).toEqual({ pt: 1_700_000_000_500, c: 0, d: 'phone-1' })
    expect(compareHlc(t1, t2)).toBeLessThan(0)
    expect(compareHlc(t2, t3)).toBeLessThan(0)
    expect(compareHlc(t3, t4)).toBeLessThan(0)
  })

  it('advances local clock past a future-skewed remote timestamp on receive', () => {
    const phone = new HlcClock('phone-a')
    const desktop = new HlcClock('desktop-b')

    const desktopStamp = desktop.tick(1_800_000_000_000)
    const afterReceive = phone.receive(desktopStamp, 1_700_000_000_000)
    const nextLocal = phone.tick(1_700_000_000_100)

    expect(compareHlc(afterReceive, desktopStamp)).toBeGreaterThan(0)
    expect(compareHlc(nextLocal, afterReceive)).toBeGreaterThan(0)
  })

  it('merges disjoint field edits without overwriting and converges deterministically on conflicts', () => {
    const phoneClock = new HlcClock('dev-a')
    const desktopClock = new HlcClock('dev-b')

    const t0 = phoneClock.tick(1_000)
    type ActivityEditable = { name: string; gear_id: string | null; visibility: string }
    const baseRecord: ActivityEditable = {
      name: 'Morning Ride',
      gear_id: null,
      visibility: 'private',
    }
    const baseClocks = stampFieldClocks({}, ['name', 'gear_id', 'visibility'], t0)

    // Phone edits name; desktop edits gear_id and also edits visibility at the exact same ms.
    const phoneEdit = phoneClock.tick(2_000)
    const phoneRecord: ActivityEditable = {
      ...baseRecord,
      name: 'Sunrise Loop',
      visibility: 'public',
    }
    const phoneClocks = stampFieldClocks(baseClocks, ['name', 'visibility'], phoneEdit)

    const desktopEdit = desktopClock.tick(2_000)
    const desktopRecord: ActivityEditable = {
      ...baseRecord,
      gear_id: 'bike-1',
      visibility: 'followers',
    }
    const desktopClocks = stampFieldClocks(baseClocks, ['gear_id', 'visibility'], desktopEdit)

    const fields = ['name', 'gear_id', 'visibility'] as const
    const phoneMerged = mergeFieldsWithHlc(
      phoneRecord,
      phoneClocks,
      desktopRecord,
      desktopClocks,
      fields,
    )
    const desktopMerged = mergeFieldsWithHlc(
      desktopRecord,
      desktopClocks,
      phoneRecord,
      phoneClocks,
      fields,
    )

    // Both peers converge to the exact same state regardless of sync direction.
    expect(phoneMerged.merged).toEqual(desktopMerged.merged)
    expect(phoneMerged.merged.name).toBe('Sunrise Loop')
    expect(phoneMerged.merged.gear_id).toBe('bike-1')
    // Tie at pt=2000, c=0 broken deterministically by device id ('dev-b' > 'dev-a').
    expect(phoneMerged.merged.visibility).toBe('followers')
    expect(phoneMerged.changedFields).toEqual(['gear_id', 'visibility'])
    expect(phoneMerged.conflicts.find((c) => c.field === 'visibility')).toMatchObject({
      winner: 'remote',
      localValue: 'public',
      remoteValue: 'followers',
    })

    const roundTripped = parseFieldClocks(serializeFieldClocks(phoneMerged.clocks))
    expect(roundTripped).toEqual(phoneMerged.clocks)
  })

  it('picks the lexicographically smaller UUID as canonical regardless of argument order', () => {
    const a = '11111111-1111-4111-8111-111111111111'
    const b = '99999999-9999-4999-8999-999999999999'
    expect(chooseCanonicalUuid(a, b)).toEqual({ canonicalId: a, aliasId: b })
    expect(chooseCanonicalUuid(b, a)).toEqual({ canonicalId: a, aliasId: b })
  })
})
