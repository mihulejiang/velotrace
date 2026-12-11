/**
 * Hybrid Logical Clock (HLC) and deterministic field-level LWW merge utilities.
 *
 * Aligns with VeloTrace's bidirectional LAN sync design (`iOS端技术方案.md §3.2 & §5.5`):
 * every editable field carries an HLC `{ pt, c, d }` so concurrent edits on phone
 * and desktop converge deterministically even under clock skew or clock rollback.
 */

export interface HlcTimestamp {
  /** Physical wall-clock component in milliseconds since Unix epoch (monotonically non-decreasing). */
  pt: number
  /** Logical counter for events sharing the same physical millisecond. */
  c: number
  /** Stable device identifier tie-breaker (UUID). */
  d: string
}

export type FieldClocks = Record<string, HlcTimestamp>

export interface FieldMergeConflict {
  field: string
  winner: 'local' | 'remote'
  localValue: unknown
  remoteValue: unknown
  localClock: HlcTimestamp | null
  remoteClock: HlcTimestamp | null
}

export interface FieldMergeResult<T extends Record<string, unknown>> {
  merged: T
  clocks: FieldClocks
  changedFields: string[]
  conflicts: FieldMergeConflict[]
}

/**
 * Deterministic total order over two HLC timestamps: compares `pt`, then `c`, then `d`.
 *
 * @returns Negative if `a < b`, 0 if equal, positive if `a > b`.
 */
export function compareHlc(a: HlcTimestamp, b: HlcTimestamp): number {
  if (a.pt !== b.pt) return a.pt < b.pt ? -1 : 1
  if (a.c !== b.c) return a.c < b.c ? -1 : 1
  if (a.d === b.d) return 0
  return a.d < b.d ? -1 : 1
}

/**
 * Checks whether an unknown value is a structurally valid {@link HlcTimestamp}.
 */
export function isValidHlc(value: unknown): value is HlcTimestamp {
  if (!value || typeof value !== 'object') return false
  const record = value as Record<string, unknown>
  return (
    typeof record.pt === 'number' &&
    Number.isFinite(record.pt) &&
    typeof record.c === 'number' &&
    Number.isInteger(record.c) &&
    record.c >= 0 &&
    typeof record.d === 'string' &&
    record.d.length > 0
  )
}

/**
 * Stateful monotonic Hybrid Logical Clock bound to a single device id.
 */
export class HlcClock {
  private pt: number
  private c: number

  constructor(
    readonly deviceId: string,
    initial?: { pt: number; c: number },
  ) {
    this.pt = initial ? Math.max(0, Math.floor(initial.pt)) : 0
    this.c = initial ? Math.max(0, Math.floor(initial.c)) : 0
  }

  /**
   * Generates a new local HLC strictly greater than any timestamp produced or observed so far.
   *
   * @param nowMs - Optional physical clock reading in ms (defaults to `Date.now()`).
   */
  tick(nowMs: number = Date.now()): HlcTimestamp {
    const physical = Math.floor(nowMs)
    if (physical > this.pt) {
      this.pt = physical
      this.c = 0
    } else {
      this.c += 1
    }
    return { pt: this.pt, c: this.c, d: this.deviceId }
  }

  /**
   * Advances the local clock on receiving a remote HLC so all subsequent local ticks sort after it.
   *
   * @param remote - Remote timestamp observed from a sync peer.
   * @param nowMs - Optional physical clock reading in ms (defaults to `Date.now()`).
   */
  receive(remote: HlcTimestamp, nowMs: number = Date.now()): HlcTimestamp {
    const physicalNow = Math.floor(nowMs)
    const nextPt = Math.max(physicalNow, this.pt, Math.floor(remote.pt))
    if (nextPt === this.pt && nextPt === remote.pt) {
      this.c = Math.max(this.c, remote.c) + 1
    } else if (nextPt === this.pt) {
      this.c += 1
    } else if (nextPt === remote.pt) {
      this.c = remote.c + 1
    } else {
      this.c = 0
    }
    this.pt = nextPt
    return { pt: this.pt, c: this.c, d: this.deviceId }
  }

  /** Returns the current clock state without advancing it. */
  snapshot(): HlcTimestamp {
    return { pt: this.pt, c: this.c, d: this.deviceId }
  }
}

/**
 * Parses a stored `field_clocks_json` column safely into a {@link FieldClocks} map.
 */
export function parseFieldClocks(json: string | null | undefined): FieldClocks {
  if (!json) return {}
  try {
    const parsed = JSON.parse(json) as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
    const out: FieldClocks = {}
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (isValidHlc(value)) {
        out[key] = { pt: value.pt, c: value.c, d: value.d }
      }
    }
    return out
  } catch {
    return {}
  }
}

/** Serializes a {@link FieldClocks} map to canonical JSON for SQLite storage. */
export function serializeFieldClocks(clocks: FieldClocks): string {
  return JSON.stringify(clocks)
}

/**
 * Stamps a set of edited fields with a fresh HLC timestamp and returns the updated clocks map.
 */
export function stampFieldClocks(
  existing: FieldClocks,
  fields: readonly string[],
  stamp: HlcTimestamp,
): FieldClocks {
  const next: FieldClocks = { ...existing }
  for (const field of fields) {
    next[field] = stamp
  }
  return next
}

/**
 * Performs deterministic field-level LWW merge between a local and remote record using their HLCs.
 *
 * Fields present only in remote (or with a strictly newer remote HLC) update the merged record;
 * ties never happen across distinct devices because `d` breaks ties identically on every peer.
 */
export function mergeFieldsWithHlc<T extends Record<string, unknown>>(
  localRecord: T,
  localClocks: FieldClocks,
  remoteRecord: Partial<T>,
  remoteClocks: FieldClocks,
  fields: readonly (keyof T & string)[],
): FieldMergeResult<T> {
  const merged = { ...localRecord }
  const clocks: FieldClocks = { ...localClocks }
  const changedFields: string[] = []
  const conflicts: FieldMergeConflict[] = []

  for (const field of fields) {
    if (!(field in remoteRecord)) continue
    const remoteClock = remoteClocks[field] ?? null
    const localClock = localClocks[field] ?? null
    if (!remoteClock) continue

    const localValue = localRecord[field]
    const remoteValue = remoteRecord[field]

    if (!localClock) {
      merged[field] = remoteValue as T[typeof field]
      clocks[field] = remoteClock
      if (localValue !== remoteValue) {
        changedFields.push(field)
      }
      continue
    }

    const cmp = compareHlc(remoteClock, localClock)
    if (cmp > 0) {
      if (localValue !== remoteValue) {
        conflicts.push({
          field,
          winner: 'remote',
          localValue,
          remoteValue,
          localClock,
          remoteClock,
        })
        changedFields.push(field)
      }
      merged[field] = remoteValue as T[typeof field]
      clocks[field] = remoteClock
    } else if (cmp < 0 && localValue !== remoteValue) {
      conflicts.push({
        field,
        winner: 'local',
        localValue,
        remoteValue,
        localClock,
        remoteClock,
      })
    }
  }

  return { merged, clocks, changedFields, conflicts }
}

/**
 * Deterministically picks the canonical UUID when two peers independently imported the same
 * `dedup_key`: the lexicographically smaller UUID always wins on both sides.
 */
export function chooseCanonicalUuid(
  idA: string,
  idB: string,
): { canonicalId: string; aliasId: string } {
  const normA = idA.toLowerCase()
  const normB = idB.toLowerCase()
  return normA <= normB ? { canonicalId: idA, aliasId: idB } : { canonicalId: idB, aliasId: idA }
}
