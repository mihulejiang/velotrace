/**
 * Reading the user's video clips in the browser (Mediabunny over WebCodecs): metadata, frames at
 * exact times for the export, and audio for the soundtrack. Files are read where they are; nothing
 * is uploaded.
 */
import {
  ALL_FORMATS,
  AudioBufferSink,
  BlobSource,
  CanvasSink,
  Input,
  InputDisposedError,
  type InputVideoTrack,
} from 'mediabunny'

import { startFromFileName, type FilmClipSource } from './filmClips'

function openInput(file: Blob): Input {
  return new Input({ source: new BlobSource(file), formats: ALL_FORMATS })
}

/**
 * Builds a deterministic per-file clip id so identically named videos from different
 * cameras or folders (e.g. `CLIP0001.MP4`) do not collide while keeping IndexedDB
 * restore and persisted `clipPicks`/`clipIn` edits stable across reloads.
 */
export function clipSourceId(file: Pick<File, 'name' | 'size' | 'lastModified'>): string {
  return `${file.name}::${file.size}::${file.lastModified}`
}

/**
 * Reads a clip's recording start, length, size, and whether this browser can decode it. The start
 * is the container's creation time (cameras write it in UTC), else the date and time in the name.
 *
 * @param file - The picked file.
 * @param timezone - The ride's time zone, for reading a time from the file name.
 */
export async function readClipSource(file: File, timezone: string | null): Promise<FilmClipSource> {
  const input = openInput(file)
  try {
    const [tags, durationS, video, audio] = await Promise.all([
      input.getMetadataTags().catch(() => null),
      input.computeDuration(),
      input.getPrimaryVideoTrack(),
      input.getPrimaryAudioTrack(),
    ])
    const created = tags?.creationTime ?? tags?.date ?? null
    const startMs =
      created && Number.isFinite(created.getTime()) && created.getUTCFullYear() > 2000
        ? created.getTime()
        : startFromFileName(file.name, timezone)
    return {
      id: clipSourceId(file),
      name: file.name,
      startMs,
      durationS,
      width: video?.displayWidth ?? 0,
      height: video?.displayHeight ?? 0,
      hasAudio: audio !== null && (await audio.canDecode()),
      decodable: video !== null && (await video.canDecode()),
    }
  } finally {
    input.dispose()
  }
}

/** Decoded frames of one clip, scaled to cover the film frame. */
export class ClipFrames {
  private input: Input
  private sink: Promise<CanvasSink | null>
  private disposed = false

  constructor(file: Blob, width: number, height: number) {
    this.input = openInput(file)
    this.sink = this.input
      .getPrimaryVideoTrack()
      .then((track: InputVideoTrack | null) =>
        track && !this.disposed
          ? new CanvasSink(track, { width, height, fit: 'cover', poolSize: 2 })
          : null,
      )
      .catch(this.onInputError)
  }

  private onInputError = (error: unknown): null => {
    if (this.disposed && error instanceof InputDisposedError) return null
    throw error
  }

  /** The frame showing at `timestampS` in the clip, or `null`. */
  async frameAt(timestampS: number): Promise<HTMLCanvasElement | OffscreenCanvas | null> {
    if (this.disposed) return null
    const sink = await this.sink
    if (!sink || this.disposed) return null
    const wrapped = await sink.getCanvas(Math.max(0, timestampS)).catch(this.onInputError)
    return this.disposed ? null : (wrapped?.canvas ?? null)
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.input.dispose()
  }
}

/**
 * Decodes the clip's audio between two times into one buffer.
 *
 * @returns The audio, or `null` when the clip has none this browser can decode.
 */
export async function decodeClipAudio(
  file: Blob,
  fromS: number,
  toS: number,
): Promise<AudioBuffer | null> {
  const input = openInput(file)
  try {
    const track = await input.getPrimaryAudioTrack()
    if (!track || !(await track.canDecode())) return null
    const sink = new AudioBufferSink(track)
    const parts: { buffer: AudioBuffer; timestamp: number }[] = []
    for await (const wrapped of sink.buffers(fromS, toS)) parts.push(wrapped)
    if (parts.length === 0) return null
    const { sampleRate, numberOfChannels } = parts[0]!.buffer
    const length = Math.max(1, Math.round((toS - fromS) * sampleRate))
    const out = new AudioBuffer({ length, numberOfChannels, sampleRate })
    for (const { buffer, timestamp } of parts) {
      const offset = Math.round((timestamp - fromS) * sampleRate)
      for (let c = 0; c < numberOfChannels; c += 1) {
        const data = buffer.getChannelData(Math.min(c, buffer.numberOfChannels - 1))
        const start = Math.max(0, -offset)
        const end = Math.min(data.length, length - offset)
        if (end > start) out.getChannelData(c).set(data.subarray(start, end), offset + start)
      }
    }
    return out
  } finally {
    input.dispose()
  }
}
