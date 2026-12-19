import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { ActivityType } from '@/features/activities/types'
import { LocalDatabase } from '@/local/db/database'
import { parseFieldClocks } from '@/local/db/hlc'
import { ingestActivityFileBytes } from '@/local/handlers/activities'
import { LocalApiEngine } from '@/local/router'
import type { Schemas } from '@/types'

import { NodeSqliteDriver } from './nodeSqliteDriver'

const time = '2026-03-12T00:00:00Z'
const gpx = new TextEncoder().encode(
  '<gpx version="1.1"><trk><type>cycling</type><trkseg>' +
    '<trkpt lat="31.2" lon="121.1"><time>' +
    time +
    '</time></trkpt>' +
    '<trkpt lat="31.3" lon="121.2"><time>2026-03-12T00:01:00Z</time></trkpt>' +
    '</trkseg></trk></gpx>',
)
const flags = [
  'start_time',
  'location',
  'map',
  'hr',
  'power',
  'cadence',
  'elevation',
  'speed',
  'pace',
  'laps',
  'workout_sets_steps',
  'gear',
]
const sports: ActivityType[] = [
  'ride',
  'gravel_ride',
  'mtb_ride',
  'virtual_ride',
  'run',
  'trail_run',
  'virtual_run',
  'walk',
  'hike',
  'open_water_swimming',
  'tennis',
  'alpine_ski',
  'nordic_ski',
  'snowboard',
  'windsurf',
]

describe('local activity defaults and public reads', () => {
  let driver: NodeSqliteDriver
  let engine: LocalApiEngine
  let db: LocalDatabase

  beforeEach(async () => {
    driver = new NodeSqliteDriver()
    db = new LocalDatabase(driver)
    await db.init()
    engine = new LocalApiEngine(db)
  })

  afterEach(() => {
    driver.cleanup()
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  async function api(path: string, options?: RequestInit) {
    return engine.handleRequest(new Request('http://local.velotrace/api/v1' + path, options))
  }

  async function get<T = Record<string, unknown>>(path: string): Promise<T> {
    const response = await api(path)
    expect(response.status).toBe(200)
    return response.json()
  }

  async function seed(privacy: Record<string, boolean> = {}) {
    const id = (await engine.ingestFile(gpx, 'track.gpx')).activityIds[0]!
    await db.execute(
      `UPDATE activities SET visibility='public', privacy_json=?, private_notes='private',
      strava_activity_id='123', garminconnect_activity_id=456, gear_id='bike',
      city='A', town='B', country='C', average_power=200, max_power=300, normalized_power=220,
      average_cad=80, max_cad=90, total_cycles=120, average_hr=145, max_hr=175,
      elevation_gain=12, elevation_loss=8, average_speed=10, max_speed=12, pace=15 WHERE id=?`,
      [JSON.stringify(privacy), id],
    )
    await db.execute('DELETE FROM activity_laps WHERE activity_id = ?', [id])
    for (const [key, startTime, index] of [
      ['a', '2026-03-12T00:01:00Z', 2],
      ['c', time, 1],
      ['b', time, 1],
    ] as const) {
      await db.execute(
        'INSERT INTO activity_sets (id, activity_id, start_time, duration, set_type) VALUES (?, ?, ?, ?, ?)',
        [key, id, startTime, 30, 'active'],
      )
      await db.execute(
        'INSERT INTO activity_workout_steps (id, activity_id, message_index, duration_type) VALUES (?, ?, ?, ?)',
        [key, id, index, 'time'],
      )
    }
    await db.execute(
      `INSERT INTO activity_laps (id,activity_id,lap_index,updated_at,start_time,
      start_position_lat,start_position_long,end_position_lat,end_position_long,
      avg_heart_rate,max_heart_rate,avg_power,max_power,normalized_power,avg_cadence,max_cadence,
      total_cycles,total_ascent,total_descent,enhanced_avg_speed,enhanced_max_speed,enhanced_avg_pace,
      enhanced_max_pace,total_distance)
      VALUES ('lap', ?, 1, ?, ?, 31,121,32,122,145,175,200,300,220,80,90,120,12,8,10,12,15,13,888)`,
      [id, time, time],
    )
    await db.writeActivityStreams(id, {
      lat_lon: [
        { time, lat: 31, lon: 121, segment_start: true },
        { time, lat: 32, lon: 122 },
      ],
      heart_rate: [{ time, hr: 150 }],
      power: [{ time, power: 200 }],
      cadence: [{ time, cad: 80 }],
      elevation: [{ time, ele: 123 }],
      speed: [{ time, vel: 10 }],
      pace: [{ time, pace: 15 }],
      temperature: [{ time, temp: 25 }],
    })
    return '/activities/' + id
  }

  it('copies all twelve profile privacy defaults once on ingestion', async () => {
    const defaults = Object.fromEntries(flags.map((k) => ['hide_activity_' + k, true]))
    const patch = await api('/profile/privacy', {
      method: 'PATCH',
      headers: { 'If-Match': '"1"' },
      body: JSON.stringify({ ...defaults, default_activity_visibility: 'public' }),
    })
    expect(patch.status).toBe(200)
    const id = (await engine.ingestFile(gpx, 'track.gpx')).activityIds[0]!
    const row = await db.queryOne<{ privacy_json: string; visibility: string }>(
      'SELECT privacy_json, visibility FROM activities',
    )
    expect(row?.visibility).toBe('public')
    const expected = Object.fromEntries(flags.map((k) => ['hide_' + k, true]))
    expect(JSON.parse(row!.privacy_json)).toEqual(expected)
    await db.execute("UPDATE user_profile SET privacy_json = '{}'")
    expect(await get('/activities/' + id)).toMatchObject(expected)
  })

  it.each(sports)('uses the profile gear for %s', async (sport) => {
    const key = (sport === 'open_water_swimming' ? 'ows' : sport) + '_gear_id'
    await db.execute('UPDATE user_profile SET default_gear_json = ?', [
      JSON.stringify({ [key]: 'favorite' }),
    ])
    const result = await ingestActivityFileBytes(engine.context, gpx, 'track.gpx', {
      activityTypeOverride: sport,
    })
    expect(await get('/activities/' + result.activityIds[0])).toMatchObject({
      gear_id: 'favorite',
      activity_type: sport,
    })
  })

  it('learns a Strava export ID on a file match and keeps it across byte changes', async () => {
    const id = (await engine.ingestFile(gpx, 'track.gpx')).activityIds[0]
    const options = { stravaActivityId: '12345' }
    await ingestActivityFileBytes(engine.context, gpx, 'track.gpx', options)
    const updated = new TextEncoder().encode(new TextDecoder().decode(gpx) + ' ')
    const result = await ingestActivityFileBytes(engine.context, updated, 'track.gpx', options)
    expect(result.duplicateIds).toEqual([id])
    const row = await db.queryOne<{ field_clocks_json: string }>(
      'SELECT field_clocks_json FROM activities',
    )
    expect(parseFieldClocks(row!.field_clocks_json).strava_activity_id).toBeDefined()
  })

  it('keeps provider ids and their clocks on the owner record only', async () => {
    const options = { stravaActivityId: '12345' }
    const id = (await ingestActivityFileBytes(engine.context, gpx, 'track.gpx', options))
      .activityIds[0]!
    const row = await db.queryOne<{ strava_activity_id: string; field_clocks_json: string }>(
      'SELECT strava_activity_id,field_clocks_json FROM activities',
    )
    expect(row?.strava_activity_id).toBe('12345')
    expect(parseFieldClocks(row!.field_clocks_json).strava_activity_id).toBeDefined()
    const path = '/activities/' + id
    await db.execute("UPDATE activities SET visibility='public'")
    expect(await get(path)).toMatchObject({ strava_activity_id: 12345 })
    expect(await get('/public' + path)).toMatchObject({ strava_activity_id: null })
  })

  it.each(['private', 'followers', 'hidden', 'missing'])(
    'does not expose %s activity or its children',
    async (state) => {
      let path = '/public' + (await seed())
      if (state === 'hidden') await db.execute('UPDATE activities SET is_hidden=1')
      else if (state === 'missing') path = '/public/activities/missing'
      else await db.execute('UPDATE activities SET visibility=?', [state])
      const read = vi.spyOn(db, 'readActivityStreams')
      for (const child of ['', '/detail', '/streams/map']) {
        const res = await api(path + child)
        expect(res.status).toBe(404)
        expect(await res.json()).toMatchObject({ type: 'urn:velotrace:error:not-found' })
      }
      for (const child of ['streams', 'laps', 'sets', 'workout-steps']) {
        expect(await get(path + '/' + child + '?page_number=2&num_records=3')).toMatchObject({
          items: [],
          total: 0,
          page: 2,
          page_size: 3,
        })
      }
      expect(read).not.toHaveBeenCalled()
    },
  )

  it('redacts owner identifiers, timestamps, location, gear, metrics and laps for public readers', async () => {
    const path = await seed(
      Object.fromEntries(flags.filter((k) => k !== 'laps').map((k) => ['hide_' + k, true])),
    )
    const pub = '/public' + path
    const activity = await get(pub)
    const detail = await get<{ activity: Schemas['ActivityRead']; laps: { items: object[] } }>(
      pub + '/detail',
    )
    expect(detail.activity).toEqual(activity)
    expect(activity).not.toHaveProperty('private_notes')
    expect(activity).not.toHaveProperty('import_info')
    const hidden = [
      'start_time',
      'end_time',
      'created_at',
      'updated_at',
      'timezone',
      'city',
      'town',
      'country',
      'gear_id',
      'map_thumbnail_url',
      'average_hr',
      'max_hr',
      'average_power',
      'max_power',
      'normalized_power',
      'average_cad',
      'max_cad',
      'total_cycles',
      'elevation_gain',
      'elevation_loss',
      'average_speed',
      'max_speed',
      'pace',
      'garminconnect_activity_id',
      'strava_activity_id',
      'garminconnect_gear_id',
      'strava_gear_id',
    ]
    expect(activity).toMatchObject(Object.fromEntries(hidden.map((key) => [key, null])))
    const laps = await get<{ items: object[] }>(pub + '/laps')
    expect(detail.laps).toEqual(laps)
    expect(laps.items).toHaveLength(1)
    const lapFields = [
      'start_time',
      'start_position_lat',
      'start_position_long',
      'end_position_lat',
      'end_position_long',
      'avg_heart_rate',
      'max_heart_rate',
      'avg_power',
      'max_power',
      'normalized_power',
      'avg_cadence',
      'max_cadence',
      'total_cycles',
      'total_ascent',
      'total_descent',
      'enhanced_avg_speed',
      'enhanced_max_speed',
      'enhanced_avg_pace',
      'enhanced_max_pace',
    ]
    expect(laps.items[0]).toMatchObject({
      total_distance: 888,
      ...Object.fromEntries(lapFields.map((key) => [key, null])),
    })
    expect(await get(pub + '/streams')).toMatchObject({
      total: 1,
      items: [{ stream_type: 'temperature', stream_waypoints: [{ temp: 25 }] }],
    })
    expect((await api(pub + '/streams/heart_rate')).status).toBe(404)
    expect(await get(path + '/streams/heart_rate')).toMatchObject({
      stream_waypoints: [{ time, hr: 150 }],
    })
    expect(await get(path)).toMatchObject({
      private_notes: 'private',
      total_cycles: 120,
      gear_id: 'bike',
      average_hr: 145,
    })
    expect(await get(path + '/laps')).toMatchObject({
      items: [{ avg_power: 200, start_time: time, total_cycles: 120 }],
    })
  })

  it('orders workout pages, masks public set times and removes child rows on deletion', async () => {
    const path = await seed({ hide_start_time: true })
    for (const prefix of [path, '/public' + path]) {
      const sets = await get<Schemas['Page_ActivitySetsRead_']>(prefix + '/sets')
      const steps = await get<Schemas['Page_ActivityWorkoutStepsRead_']>(prefix + '/workout-steps')
      expect(sets.items.map((row) => row.start_time)).toEqual(
        prefix === path ? [time, time, '2026-03-12T00:01:00Z'] : [null, null, null],
      )
      expect(await get(prefix + '/detail')).toMatchObject({ sets, workout_steps: steps })
      for (const [child, page] of [
        ['sets', sets],
        ['workout-steps', steps],
      ] as const) {
        expect(page.items.map((row) => row.id)).toEqual(['b', 'c', 'a'])
        expect(await get(prefix + '/' + child + '?page_number=2&num_records=1')).toEqual({
          items: [page.items[1]],
          page: 2,
          page_size: 1,
          previous: 1,
          next: 3,
          total: 3,
        })
      }
    }
    expect((await api(path, { method: 'DELETE', headers: { 'If-Match': '"1"' } })).status).toBe(204)
    expect(await db.query('SELECT * FROM activity_sets')).toEqual([])
    expect(await db.query('SELECT * FROM activity_workout_steps')).toEqual([])
  })

  it('hides laps and workout pages, masks times on every stream and paginates after filtering', async () => {
    const path = await seed({
      hide_start_time: true,
      hide_laps: true,
      hide_workout_sets_steps: true,
      hide_power: true,
    })
    const pub = '/public' + path
    const empty = { items: [], total: 0 }
    expect(await get(pub + '/detail')).toMatchObject({
      laps: empty,
      sets: empty,
      workout_steps: empty,
      activity: { average_hr: 145, total_cycles: 120 },
    })
    for (const child of ['laps', 'sets', 'workout-steps'])
      expect(await get(pub + '/' + child)).toMatchObject(empty)
    expect(await get(path + '/detail')).toMatchObject({
      sets: { total: 3, items: [{ start_time: time }, { start_time: time }, { id: 'a' }] },
      workout_steps: { total: 3 },
    })
    const streams = await get<{ items: Schemas['ActivityStreamResponse'][] }>(pub + '/streams')
    expect(streams.items).toHaveLength(7)
    for (const stream of streams.items) {
      expect(stream.stream_type).not.toBe('power')
      for (const wp of stream.stream_waypoints) expect(wp).not.toHaveProperty('time')
    }
    expect(await get(pub + '/streams?num_records=2&page_number=2')).toMatchObject({
      total: 7,
      page: 2,
      page_size: 2,
      items: streams.items.slice(2, 4),
    })
    const map = await get(pub + '/streams/map')
    expect(map.stream_waypoints).toEqual([
      { lat: 31, lon: 121, segment_start: true },
      { lat: 32, lon: 122 },
    ])
    expect((await api(pub + '/streams/power')).status).toBe(404)
    expect((await api(path + '/streams/unknown')).status).toBe(404)
    expect(await get(path + '/streams')).toMatchObject({ total: 8 })
  })

  it('uses completed age for HR zones in list and single stream even when the user is undiscoverable', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-08-10T19:00:00Z'))
    const path = await seed()
    await db.execute("UPDATE user_profile SET birthdate='1986-08-11', timezone='UTC+05:30'")
    const expected = { hr: { zone_1: { hr: '< 108' }, zone_4: { percent: 100 } } }
    for (const prefix of ['', '/public']) {
      const streams = await get<{ items: Schemas['ActivityStreamResponse'][] }>(
        prefix + path + '/streams',
      )
      const hr = streams.items.find((s) => s.stream_type === 'heart_rate')
      expect(hr?.zone_percentages).toMatchObject(expected)
      expect(await get(prefix + path + '/streams/heart_rate')).toEqual(hr)
    }
  })
})
