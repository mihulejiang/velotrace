/** Film templates: each sets the pacing, holds, cards, camera and visual mood of the generated cut. */
export type FilmTemplateId = 'documentary' | 'beat' | 'climb'

/** HUD visual presentation modes. */
export type FilmHudStyle = 'minimal' | 'telemetry' | 'off'

/** Corner map overlay shown during action-camera clips. */
export type FilmClipInset = 'route' | 'map' | 'off'

/** Map atmosphere and colour grading mood. */
export type FilmAtmosphere = 'cinema' | 'vivid' | 'alpine'

export const FILM_HUD_STYLE_IDS: readonly FilmHudStyle[] = ['minimal', 'telemetry', 'off']
export const FILM_CLIP_INSET_IDS: readonly FilmClipInset[] = ['route', 'map', 'off']

export interface FilmStyle {
  /** How long a photo, a video clip or the summit holds the ride, in seconds. */
  holdS: { photo: number; summit: number; clip: number }
  /** How long a highlight card stays up while the ride carries on. */
  cardS: number
  /** How long a place-name card stays up. */
  placeS: number
  /** Pace weight of climbs (≥ 4 %), relative to 1 on the flat. */
  climbWeight: number
  /** Extra pace weight right at a moment, fading out over the approach. */
  eventWeight: number
  /** The ride keeps at least this share of the film, whatever the holds ask for. */
  minRideShare: number
  /** Camera smoothing, as a Gaussian sigma in seconds. */
  smoothSigmaS: number
  /** Added to the follow camera's zoom (positive is closer). */
  zoomBias: number
  /** Climbs are filmed from this far to the side, in degrees. */
  climbBearingOffset: number
  /** The summit hold orbits this far around the top, in degrees. */
  summitOrbitDeg: number
  /** Cuts and card starts move to a music beat within this many seconds (0 = never). */
  beatSnapS: number
  /** Map atmosphere and colour grading preset paired with this template. */
  atmosphere: FilmAtmosphere
  /** Primary HUD and marker accent colour for this template. */
  accent: string
  /** Default HUD presentation when the user has not chosen a specific style. */
  defaultHudStyle: Exclude<FilmHudStyle, 'off'>
  /** Whether the elevation profile is emphasized with gradient colouring. */
  emphasizeProfile: boolean
  /** Whether the rider aura responds subtly to detected music beats. */
  beatPulse: boolean
}

export const FILM_TEMPLATE_IDS: readonly FilmTemplateId[] = ['documentary', 'beat', 'climb']

export const FILM_TEMPLATES: Record<FilmTemplateId, FilmStyle> = {
  // Calm and complete: long holds, borderless cinema HUD, refined slate atmosphere.
  documentary: {
    holdS: { photo: 3.2, summit: 2.4, clip: 3.5 },
    cardS: 2.6,
    placeS: 2.6,
    climbWeight: 1.6,
    eventWeight: 1.8,
    minRideShare: 0.45,
    smoothSigmaS: 0.6,
    zoomBias: 0,
    climbBearingOffset: 55,
    summitOrbitDeg: 80,
    beatSnapS: 0.25,
    atmosphere: 'cinema',
    accent: '#2dd4a7',
    defaultHudStyle: 'minimal',
    emphasizeProfile: false,
    beatPulse: false,
  },
  // Short and punchy: brief holds and cards, tighter camera, compact telemetry dock on the beat.
  beat: {
    holdS: { photo: 1.6, summit: 1.3, clip: 2 },
    cardS: 1.6,
    placeS: 1.8,
    climbWeight: 1.3,
    eventWeight: 1,
    minRideShare: 0.55,
    smoothSigmaS: 0.35,
    zoomBias: 0.35,
    climbBearingOffset: 40,
    summitOrbitDeg: 60,
    beatSnapS: 0.45,
    atmosphere: 'vivid',
    accent: '#22d3ee',
    defaultHudStyle: 'telemetry',
    emphasizeProfile: false,
    beatPulse: true,
  },
  // The climbs are the story: alpine contrast, heightened gradient profile, warm gold accent.
  climb: {
    holdS: { photo: 2.4, summit: 3.4, clip: 3 },
    cardS: 2.8,
    placeS: 2.4,
    climbWeight: 3,
    eventWeight: 1.2,
    minRideShare: 0.45,
    smoothSigmaS: 0.7,
    zoomBias: 0.2,
    climbBearingOffset: 75,
    summitOrbitDeg: 120,
    beatSnapS: 0.25,
    atmosphere: 'alpine',
    accent: '#f59e0b',
    defaultHudStyle: 'telemetry',
    emphasizeProfile: true,
    beatPulse: false,
  },
}

/** Hold lengths the timeline lets the user set, in seconds. */
export const HOLD_RANGE_S: readonly [number, number] = [0.8, 6]

/** Seconds of rounding tolerance shared by clip picking, script cuts and pause controls. */
export const FILM_TIME_EPSILON_S = 1e-6
