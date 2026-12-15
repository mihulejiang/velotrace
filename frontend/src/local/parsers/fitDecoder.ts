/**
 * Zero-dependency pure TypeScript Garmin FIT binary protocol decoder.
 *
 * Implements FIT 1.0/2.0 header framing, chained files, little/big-endian field decoding,
 * definition & developer data messages, compressed timestamp headers, invalid sentinel
 * filtering, and field scaling for every message type consumed by VeloTrace.
 */

/** Garmin FIT epoch: 1989-12-31T00:00:00Z in Unix seconds. */
export const FIT_EPOCH_UNIX_SECONDS = 631_065_600

const SEMICIRCLES_TO_DEGREES = 180 / 2_147_483_648

export interface FitMessage {
  globalMsgNum: number
  name: string
  fields: Record<string, number | string>
}

interface FieldSpec {
  name: string
  scale?: number
  offset?: number
  isTimestamp?: boolean
  isSemicircle?: boolean
}

interface DefinitionField {
  fieldDefNum: number
  size: number
  baseType: number
}

interface DefinitionMessage {
  globalMsgNum: number
  littleEndian: boolean
  fields: DefinitionField[]
  devFieldBytes: number
}

export const FIT_MSG = {
  FILE_ID: 0,
  DEVICE_SETTINGS: 2,
  SESSION: 18,
  LAP: 19,
  RECORD: 20,
  EVENT: 21,
  DEVICE_INFO: 23,
  WORKOUT: 26,
  ACTIVITY: 34,
  LENGTH: 101,
  SPLIT: 312,
  SPLIT_SUMMARY: 313,
} as const

const MSG_NAMES: Record<number, string> = {
  [FIT_MSG.FILE_ID]: 'file_id',
  [FIT_MSG.DEVICE_SETTINGS]: 'device_settings',
  [FIT_MSG.SESSION]: 'session',
  [FIT_MSG.LAP]: 'lap',
  [FIT_MSG.RECORD]: 'record',
  [FIT_MSG.EVENT]: 'event',
  [FIT_MSG.DEVICE_INFO]: 'device_info',
  [FIT_MSG.WORKOUT]: 'workout',
  [FIT_MSG.ACTIVITY]: 'activity',
  [FIT_MSG.LENGTH]: 'length',
  [FIT_MSG.SPLIT]: 'split',
  [FIT_MSG.SPLIT_SUMMARY]: 'split_summary',
}

export const FIT_SPORTS: Record<number, string> = {
  0: 'generic',
  1: 'running',
  2: 'cycling',
  3: 'transition',
  4: 'fitness_equipment',
  5: 'swimming',
  6: 'basketball',
  7: 'soccer',
  8: 'tennis',
  10: 'training',
  11: 'walking',
  12: 'nordic_ski',
  13: 'alpine_ski',
  14: 'snowboard',
  15: 'rowing',
  17: 'hiking',
  19: 'kayaking',
  21: 'ebike_ride',
  32: 'sailing',
  37: 'stand_up_paddling',
  38: 'surf',
  41: 'kayaking',
  43: 'windsurf',
  48: 'inline_skating',
  62: 'hiit',
  64: 'racquet',
}

export const FIT_SUB_SPORTS: Record<number, string> = {
  0: 'generic',
  1: 'treadmill',
  2: 'street',
  3: 'trail',
  4: 'track',
  5: 'spin',
  6: 'indoor_cycling',
  7: 'road',
  8: 'mountain',
  9: 'downhill',
  10: 'recumbent',
  11: 'cyclocross',
  12: 'hand_cycling',
  13: 'track_cycling',
  14: 'indoor_rowing',
  15: 'elliptical',
  17: 'lap_swimming',
  18: 'open_water',
  20: 'strength_training',
  26: 'cardio_training',
  27: 'indoor_walking',
  28: 'e_bike_fitness',
  43: 'yoga',
  46: 'gravel_cycling',
  47: 'e_bike_mountain',
  48: 'commuting',
  49: 'mixed_surface',
  58: 'virtual_activity',
  62: 'breathing',
  85: 'padel',
}

export const FIT_MANUFACTURERS: Record<number, string> = {
  1: 'garmin',
  2: 'garmin_fr405_antfs',
  15: 'dynastream',
  32: 'wahoo_fitness',
  38: 'bryton',
  67: 'magene',
  70: 'sigmasport',
  71: 'tomtom',
  76: 'mio_technology',
  89: 'tacx',
  95: 'stryd',
  107: 'igpsport',
  123: 'polar_electro',
  125: 'suunto',
  255: 'development',
  260: 'zwift',
  265: 'hammerhead',
  289: 'coros',
  294: 'coros',
}

export const FIT_INTENSITY: Record<number, string> = {
  0: 'active',
  1: 'rest',
  2: 'warmup',
  3: 'cooldown',
  4: 'recovery',
  5: 'interval',
  6: 'other',
}

const MESSAGE_FIELDS: Record<number, Record<number, FieldSpec>> = {
  [FIT_MSG.FILE_ID]: {
    0: { name: 'type' },
    1: { name: 'manufacturer' },
    2: { name: 'product' },
    3: { name: 'serial_number' },
    4: { name: 'time_created', isTimestamp: true },
    8: { name: 'product_name' },
  },
  [FIT_MSG.DEVICE_SETTINGS]: {
    1: { name: 'utc_offset' },
    2: { name: 'time_offset' },
  },
  [FIT_MSG.SESSION]: {
    253: { name: 'timestamp', isTimestamp: true },
    2: { name: 'start_time', isTimestamp: true },
    3: { name: 'start_position_lat', isSemicircle: true },
    4: { name: 'start_position_long', isSemicircle: true },
    5: { name: 'sport' },
    6: { name: 'sub_sport' },
    7: { name: 'total_elapsed_time', scale: 1000 },
    8: { name: 'total_timer_time', scale: 1000 },
    9: { name: 'total_distance', scale: 100 },
    10: { name: 'total_cycles' },
    11: { name: 'total_calories' },
    14: { name: 'avg_speed', scale: 1000 },
    15: { name: 'max_speed', scale: 1000 },
    16: { name: 'avg_heart_rate' },
    17: { name: 'max_heart_rate' },
    18: { name: 'avg_cadence' },
    19: { name: 'max_cadence' },
    20: { name: 'avg_power' },
    21: { name: 'max_power' },
    22: { name: 'total_ascent' },
    23: { name: 'total_descent' },
    34: { name: 'normalized_power' },
    92: { name: 'avg_fractional_cadence', scale: 128 },
    93: { name: 'max_fractional_cadence', scale: 128 },
    124: { name: 'enhanced_avg_speed', scale: 1000 },
    125: { name: 'enhanced_max_speed', scale: 1000 },
    192: { name: 'workout_feel' },
    193: { name: 'workout_rpe' },
  },
  [FIT_MSG.LAP]: {
    253: { name: 'timestamp', isTimestamp: true },
    2: { name: 'start_time', isTimestamp: true },
    3: { name: 'start_position_lat', isSemicircle: true },
    4: { name: 'start_position_long', isSemicircle: true },
    5: { name: 'end_position_lat', isSemicircle: true },
    6: { name: 'end_position_long', isSemicircle: true },
    7: { name: 'total_elapsed_time', scale: 1000 },
    8: { name: 'total_timer_time', scale: 1000 },
    9: { name: 'total_distance', scale: 100 },
    10: { name: 'total_cycles' },
    11: { name: 'total_calories' },
    13: { name: 'avg_speed', scale: 1000 },
    14: { name: 'max_speed', scale: 1000 },
    15: { name: 'avg_heart_rate' },
    16: { name: 'max_heart_rate' },
    17: { name: 'avg_cadence' },
    18: { name: 'max_cadence' },
    19: { name: 'avg_power' },
    20: { name: 'max_power' },
    21: { name: 'total_ascent' },
    22: { name: 'total_descent' },
    23: { name: 'intensity' },
    24: { name: 'lap_trigger' },
    25: { name: 'sport' },
    33: { name: 'normalized_power' },
    39: { name: 'sub_sport' },
    80: { name: 'avg_fractional_cadence', scale: 128 },
    81: { name: 'max_fractional_cadence', scale: 128 },
    110: { name: 'enhanced_avg_speed', scale: 1000 },
    111: { name: 'enhanced_max_speed', scale: 1000 },
  },
  [FIT_MSG.RECORD]: {
    253: { name: 'timestamp', isTimestamp: true },
    0: { name: 'position_lat', isSemicircle: true },
    1: { name: 'position_long', isSemicircle: true },
    2: { name: 'altitude', scale: 5, offset: 500 },
    3: { name: 'heart_rate' },
    4: { name: 'cadence' },
    5: { name: 'distance', scale: 100 },
    6: { name: 'speed', scale: 1000 },
    7: { name: 'power' },
    13: { name: 'temperature' },
    53: { name: 'fractional_cadence', scale: 128 },
    73: { name: 'enhanced_speed', scale: 1000 },
    78: { name: 'enhanced_altitude', scale: 5, offset: 500 },
  },
  [FIT_MSG.EVENT]: {
    253: { name: 'timestamp', isTimestamp: true },
    0: { name: 'event' },
    1: { name: 'event_type' },
  },
  [FIT_MSG.DEVICE_INFO]: {
    0: { name: 'device_index' },
    2: { name: 'manufacturer' },
    4: { name: 'product' },
    27: { name: 'product_name' },
  },
  [FIT_MSG.WORKOUT]: {
    8: { name: 'wkt_name' },
  },
  [FIT_MSG.ACTIVITY]: {
    253: { name: 'timestamp', isTimestamp: true },
    0: { name: 'total_timer_time', scale: 1000 },
    5: { name: 'local_timestamp' },
  },
}

/** Returns whether `bytes` begins with a valid FIT header (`'.FIT'` at bytes 8..11). */
export function isFitBytes(bytes: Uint8Array): boolean {
  if (bytes.length < 14) return false
  const headerSize = bytes[0]!
  if (headerSize < 12 || headerSize > bytes.length) return false
  return (
    bytes[8] === 0x2e && // '.'
    bytes[9] === 0x46 && // 'F'
    bytes[10] === 0x49 && // 'I'
    bytes[11] === 0x54 // 'T'
  )
}

function readSingleValue(
  view: DataView,
  bytes: Uint8Array,
  offset: number,
  size: number,
  baseType: number,
  littleEndian: boolean,
): number | string | null {
  const baseNum = baseType & 0x1f
  if (baseNum === 7) {
    // UTF-8 NUL-terminated string
    let end = offset
    const limit = offset + size
    while (end < limit && bytes[end] !== 0) end += 1
    if (end === offset) return null
    return new TextDecoder('utf-8').decode(bytes.subarray(offset, end))
  }

  switch (baseNum) {
    case 0: // enum
    case 2: // uint8
    case 13: {
      // byte
      if (size < 1) return null
      const v = view.getUint8(offset)
      return v === 0xff ? null : v
    }
    case 1: {
      // sint8
      if (size < 1) return null
      const v = view.getInt8(offset)
      return v === 0x7f ? null : v
    }
    case 3: {
      // sint16
      if (size < 2) return null
      const v = view.getInt16(offset, littleEndian)
      return v === 0x7fff ? null : v
    }
    case 4: {
      // uint16
      if (size < 2) return null
      const v = view.getUint16(offset, littleEndian)
      return v === 0xffff ? null : v
    }
    case 5: {
      // sint32
      if (size < 4) return null
      const v = view.getInt32(offset, littleEndian)
      return v === 0x7fffffff ? null : v
    }
    case 6: {
      // uint32
      if (size < 4) return null
      const v = view.getUint32(offset, littleEndian)
      return v === 0xffffffff ? null : v
    }
    case 8: {
      // float32
      if (size < 4) return null
      const bits = view.getUint32(offset, littleEndian)
      if (bits === 0xffffffff) return null
      const v = view.getFloat32(offset, littleEndian)
      return Number.isFinite(v) ? v : null
    }
    case 9: {
      // float64
      if (size < 8) return null
      const v = view.getFloat64(offset, littleEndian)
      return Number.isFinite(v) ? v : null
    }
    case 10: {
      // uint8z
      if (size < 1) return null
      const v = view.getUint8(offset)
      return v === 0 ? null : v
    }
    case 11: {
      // uint16z
      if (size < 2) return null
      const v = view.getUint16(offset, littleEndian)
      return v === 0 ? null : v
    }
    case 12: {
      // uint32z
      if (size < 4) return null
      const v = view.getUint32(offset, littleEndian)
      return v === 0 ? null : v
    }
    default:
      return null
  }
}

/**
 * Decodes all data messages in a FIT binary buffer (supporting chained FIT files).
 *
 * @throws {Error} When the file lacks a valid FIT header or has truncated record frames.
 */
export function decodeFitMessages(bytes: Uint8Array): FitMessage[] {
  if (!isFitBytes(bytes)) {
    throw new Error('Invalid FIT file: missing .FIT header signature')
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const messages: FitMessage[] = []
  let fileOffset = 0

  while (fileOffset + 12 <= bytes.length) {
    const headerSize = bytes[fileOffset]!
    if (
      headerSize < 12 ||
      fileOffset + headerSize > bytes.length ||
      bytes[fileOffset + 8] !== 0x2e ||
      bytes[fileOffset + 9] !== 0x46 ||
      bytes[fileOffset + 10] !== 0x49 ||
      bytes[fileOffset + 11] !== 0x54
    ) {
      if (messages.length > 0) break
      throw new Error('Invalid FIT header')
    }

    const dataSize = view.getUint32(fileOffset + 4, true)
    const dataStart = fileOffset + headerSize
    const dataEnd = Math.min(bytes.length, dataStart + dataSize)

    const definitions = new Map<number, DefinitionMessage>()
    let pos = dataStart
    let lastTimestamp = 0

    while (pos < dataEnd) {
      const recordHeader = bytes[pos]!
      pos += 1

      // Compressed timestamp data header
      if ((recordHeader & 0x80) !== 0) {
        const localMsgType = (recordHeader >> 5) & 0x03
        const timeOffset = recordHeader & 0x1f
        const def = definitions.get(localMsgType)
        if (!def)
          throw new Error(
            `FIT compressed record references undefined local message ${localMsgType}`,
          )

        let ts: number
        if (timeOffset >= (lastTimestamp & 0x1f)) {
          ts = (lastTimestamp & ~0x1f) + timeOffset
        } else {
          ts = (lastTimestamp & ~0x1f) + timeOffset + 0x20
        }
        lastTimestamp = ts

        const { msg, nextPos } = readDataMessage(view, bytes, pos, dataEnd, def, ts)
        pos = nextPos
        if (msg) messages.push(msg)
        continue
      }

      const isDefinition = (recordHeader & 0x40) !== 0
      const hasDevData = (recordHeader & 0x20) !== 0
      const localMsgType = recordHeader & 0x0f

      if (isDefinition) {
        if (pos + 5 > dataEnd) break
        // reserved byte at pos
        const arch = bytes[pos + 1]!
        const littleEndian = arch === 0
        const globalMsgNum = view.getUint16(pos + 2, littleEndian)
        const fieldCount = bytes[pos + 4]!
        pos += 5

        const fields: DefinitionField[] = []
        for (let i = 0; i < fieldCount; i += 1) {
          if (pos + 3 > dataEnd) break
          fields.push({
            fieldDefNum: bytes[pos]!,
            size: bytes[pos + 1]!,
            baseType: bytes[pos + 2]!,
          })
          pos += 3
        }

        let devFieldBytes = 0
        if (hasDevData && pos < dataEnd) {
          const devCount = bytes[pos]!
          pos += 1
          for (let i = 0; i < devCount; i += 1) {
            if (pos + 3 > dataEnd) break
            devFieldBytes += bytes[pos + 1]!
            pos += 3
          }
        }

        definitions.set(localMsgType, { globalMsgNum, littleEndian, fields, devFieldBytes })
      } else {
        const def = definitions.get(localMsgType)
        if (!def) {
          throw new Error(`FIT data record references undefined local message ${localMsgType}`)
        }
        const { msg, nextPos, rawTimestamp } = readDataMessage(view, bytes, pos, dataEnd, def, null)
        pos = nextPos
        if (rawTimestamp !== null) {
          lastTimestamp = rawTimestamp
        }
        if (msg) messages.push(msg)
      }
    }

    // Advance past 2-byte trailing CRC if present (chained FIT file)
    fileOffset = dataStart + dataSize + 2
  }

  return messages
}

function readDataMessage(
  view: DataView,
  bytes: Uint8Array,
  startPos: number,
  dataEnd: number,
  def: DefinitionMessage,
  compressedTimestamp: number | null,
): { msg: FitMessage | null; nextPos: number; rawTimestamp: number | null } {
  const fieldSpecs = MESSAGE_FIELDS[def.globalMsgNum]
  const fields: Record<string, number | string> = {}
  let pos = startPos
  let rawTimestamp: number | null = compressedTimestamp

  if (compressedTimestamp !== null && fieldSpecs) {
    fields.timestamp = (compressedTimestamp + FIT_EPOCH_UNIX_SECONDS) * 1000
  }

  for (const field of def.fields) {
    if (pos + field.size > dataEnd) {
      pos = dataEnd
      break
    }
    const spec = fieldSpecs?.[field.fieldDefNum]
    if (spec) {
      const raw = readSingleValue(view, bytes, pos, field.size, field.baseType, def.littleEndian)
      if (raw !== null) {
        if (typeof raw === 'number') {
          if (field.fieldDefNum === 253) {
            rawTimestamp = raw
          }
          if (spec.isTimestamp) {
            fields[spec.name] = (raw + FIT_EPOCH_UNIX_SECONDS) * 1000
          } else if (spec.isSemicircle) {
            fields[spec.name] = raw * SEMICIRCLES_TO_DEGREES
          } else if (spec.scale || spec.offset) {
            fields[spec.name] = raw / (spec.scale ?? 1) - (spec.offset ?? 0)
          } else {
            fields[spec.name] = raw
          }
        } else {
          fields[spec.name] = raw
        }
      }
    }
    pos += field.size
  }

  pos = Math.min(dataEnd, pos + def.devFieldBytes)

  if (!fieldSpecs) {
    return { msg: null, nextPos: pos, rawTimestamp }
  }

  return {
    msg: {
      globalMsgNum: def.globalMsgNum,
      name: MSG_NAMES[def.globalMsgNum] ?? `msg_${def.globalMsgNum}`,
      fields,
    },
    nextPos: pos,
    rawTimestamp,
  }
}
