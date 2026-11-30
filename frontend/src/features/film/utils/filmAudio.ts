/** Music for the film: the user's own audio file, analysed for beats and mixed to the film's length. */

export interface BeatGrid {
  /** Tempo in beats per minute. */
  bpm: number
  /** Beat times in seconds from the start of the track. */
  beats: number[]
}

const HOP = 512
const MIN_BPM = 70
const MAX_BPM = 180

/**
 * Finds the beat grid of a piece of music.
 *
 * The onset envelope is the rise in log energy from one 512-sample hop to the next, less its local
 * average. The tempo is the lag (70–180 BPM) at which the envelope best correlates with itself,
 * mildly preferring tempos near 120 BPM so a half or double tempo does not win on a tie; period and
 * phase are then refined together to the comb that lands on the most onset strength.
 *
 * @param samples - Mono samples.
 * @param sampleRate - Samples per second.
 * @returns The tempo and the beat times; no beats for silence or very short audio.
 */
export function detectBeats(samples: Float32Array, sampleRate: number): BeatGrid {
  const frames = Math.floor(samples.length / HOP)
  const energy = new Float64Array(frames)
  for (let f = 0; f < frames; f += 1) {
    let sum = 0
    for (let i = f * HOP; i < (f + 1) * HOP; i += 1) sum += samples[i]! * samples[i]!
    energy[f] = Math.log(1e-9 + sum / HOP)
  }
  const raw = new Float64Array(frames)
  for (let f = 1; f < frames; f += 1) raw[f] = Math.max(0, energy[f]! - energy[f - 1]!)
  const onset = new Float64Array(frames)
  for (let f = 0; f < frames; f += 1) {
    let sum = 0
    let n = 0
    for (let k = Math.max(0, f - 8); k <= Math.min(frames - 1, f + 8); k += 1) {
      sum += raw[k]!
      n += 1
    }
    onset[f] = Math.max(0, raw[f]! - sum / n)
  }

  const framesPerSecond = sampleRate / HOP
  const minLag = Math.max(1, Math.floor((60 / MAX_BPM) * framesPerSecond))
  const maxLag = Math.ceil((60 / MIN_BPM) * framesPerSecond)
  if (frames < maxLag * 4) return { bpm: 0, beats: [] }
  let bestLag = 0
  let bestScore = 0
  for (let lag = minLag; lag <= maxLag; lag += 1) {
    let score = 0
    for (let f = lag; f < frames; f += 1) score += onset[f]! * onset[f - lag]!
    const bpm = (60 * framesPerSecond) / lag
    score *= Math.exp(-0.5 * (Math.log2(bpm / 120) / 0.9) ** 2)
    if (score > bestScore) {
      bestScore = score
      bestLag = lag
    }
  }
  if (bestLag === 0 || bestScore <= 0) return { bpm: 0, beats: [] }

  // The autocorrelation lag is a whole number of frames, which drifts by up to half a frame per
  // beat. Refine period and phase together: comb over periods within a frame of the lag (0.02-frame
  // steps) and every phase, reading the envelope between frames, and keep the best fit.
  const at = (x: number) => {
    const i = Math.floor(x)
    const f = x - i
    return i + 1 < frames ? onset[i]! * (1 - f) + onset[i + 1]! * f : 0
  }
  let bestPeriod = bestLag
  let bestPhase = 0
  let bestFit = -1
  for (let p = bestLag - 1; p <= bestLag + 1 + 1e-9; p += 0.02) {
    for (let phase = 0; phase < p; phase += 0.5) {
      let fit = 0
      for (let x = phase; x < frames - 1; x += p) fit += at(x)
      if (fit > bestFit) {
        bestFit = fit
        bestPeriod = p
        bestPhase = phase
      }
    }
  }
  const period = bestPeriod / framesPerSecond
  const duration = samples.length / sampleRate
  const beats: number[] = []
  for (let t = bestPhase / framesPerSecond; t < duration; t += period) beats.push(t)
  return { bpm: 60 / period, beats }
}

/** Downmixes an audio buffer to mono samples. */
export function toMono(
  buffer: Pick<AudioBuffer, 'numberOfChannels' | 'length' | 'getChannelData'>,
): Float32Array {
  const mono = new Float32Array(buffer.length)
  for (let c = 0; c < buffer.numberOfChannels; c += 1) {
    const data = buffer.getChannelData(c)
    for (let i = 0; i < mono.length; i += 1) mono[i]! += data[i]! / buffer.numberOfChannels
  }
  return mono
}

/**
 * Beats of the track that fall within the film, on the film's clock. The grid is extended at its
 * tempo past the end of the track (where the music loops), which is approximate after the loop.
 */
export function filmBeats(grid: BeatGrid, offsetS: number, durationS: number): number[] {
  if (grid.beats.length === 0 || grid.bpm <= 0) return []
  const period = 60 / grid.bpm
  let t = grid.beats[0]! - offsetS
  if (t < 0) t += Math.ceil(-t / period) * period
  const beats: number[] = []
  for (; t <= durationS + 1e-9; t += period) beats.push(t)
  return beats
}

export interface MusicMix {
  offsetS: number
  durationS: number
  /** 0–1. */
  volume: number
}

export const FILM_AUDIO_RATE = 48_000

/**
 * Renders the film's soundtrack: the track from `offsetS`, looped if shorter than the film,
 * faded in over 0.5 s and out over the last 2 s, at 48 kHz stereo.
 *
 * @param buffer - The decoded music.
 * @param mix - Start offset, film length and volume.
 * @returns The soundtrack, exactly as long as the film.
 */
export async function mixFilmAudio(buffer: AudioBuffer, mix: MusicMix): Promise<AudioBuffer> {
  const length = Math.ceil(mix.durationS * FILM_AUDIO_RATE)
  const ctx = new OfflineAudioContext(2, length, FILM_AUDIO_RATE)
  const source = ctx.createBufferSource()
  source.buffer = buffer
  source.loop = true
  const gain = ctx.createGain()
  const fadeOut = Math.min(2, mix.durationS / 4)
  gain.gain.setValueAtTime(0, 0)
  gain.gain.linearRampToValueAtTime(mix.volume, 0.5)
  gain.gain.setValueAtTime(mix.volume, Math.max(0.5, mix.durationS - fadeOut))
  gain.gain.linearRampToValueAtTime(0, mix.durationS)
  source.connect(gain).connect(ctx.destination)
  source.start(0, Math.min(Math.max(0, mix.offsetS), Math.max(0, buffer.duration - 0.01)))
  return ctx.startRendering()
}
