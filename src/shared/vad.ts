import { rms } from './audio'
import type { VadSensitivity } from './types'

export type VadEvent = { type: 'level'; rms: number } | { type: 'utterance'; pcm: Float32Array }

export type VadOptions = {
  sampleRate: number
  /** RMS above this is treated as speech. */
  speechThreshold: number
  silenceMs: number
  minSpeechMs: number
  /** From this length on, an utterance ends at the next short gap between words. */
  maxUtteranceMs: number
}

/** Past maxUtteranceMs, a gap this long is enough to end the utterance. */
const SHORT_GAP_MS = 160
/** Nonstop speech is split this long after maxUtteranceMs, at its quietest moment (Whisper hears 30 s at most). */
const OVERRUN_MS = 9_000
/** How far back from there the quietest moment is looked for. */
const LOOK_BACK_MS = 6_000

const DEFAULTS: VadOptions = {
  sampleRate: 16_000,
  speechThreshold: 0.01,
  silenceMs: 550,
  minSpeechMs: 180,
  maxUtteranceMs: 15_000
}

export function vadFromSensitivity(
  sensitivity: VadSensitivity
): Pick<VadOptions, 'speechThreshold' | 'silenceMs' | 'minSpeechMs' | 'maxUtteranceMs'> {
  if (sensitivity === 'low') {
    return { speechThreshold: 0.022, silenceMs: 720, minSpeechMs: 220, maxUtteranceMs: 15_000 }
  }
  if (sensitivity === 'high') {
    return { speechThreshold: 0.006, silenceMs: 420, minSpeechMs: 140, maxUtteranceMs: 15_000 }
  }
  return { speechThreshold: 0.01, silenceMs: 550, minSpeechMs: 180, maxUtteranceMs: 15_000 }
}

/**
 * Energy VAD that cuts utterances at pauses so live dictation can
 * transcribe and insert incrementally, the way a flow-style app should.
 */
export class EnergyVad {
  private readonly options: VadOptions
  private finalizing = false
  private preRoll: Float32Array[] = []
  private preRollSamples = 0
  private speaking = false
  private speech: Float32Array[] = []
  private speechSamples = 0
  private voicedSamples = 0
  private silenceSamples = 0
  private readonly silenceLimit: number
  private readonly minSpeech: number
  private readonly maxSpeech: number
  private readonly shortGap: number
  private readonly hardLimit: number
  // Room noise, from the quietest recent 100 ms. Unknown at first, which leaves speechThreshold in charge.
  private noise = Infinity
  private blockEnergy = 0
  private blockSamples = 0

  constructor(options: Partial<VadOptions> = {}) {
    this.options = { ...DEFAULTS, ...options }
    const sr = this.options.sampleRate
    this.silenceLimit = Math.round((this.options.silenceMs / 1000) * sr)
    this.minSpeech = Math.round((this.options.minSpeechMs / 1000) * sr)
    this.maxSpeech = Math.round((this.options.maxUtteranceMs / 1000) * sr)
    this.shortGap = Math.min(this.silenceLimit, Math.round((SHORT_GAP_MS / 1000) * sr))
    this.hardLimit = this.maxSpeech + Math.round((OVERRUN_MS / 1000) * sr)
  }

  reset(): void {
    this.finalizing = false
    this.preRoll = []
    this.preRollSamples = 0
    this.noise = Infinity
    this.blockEnergy = 0
    this.blockSamples = 0
    this.resetSpeech()
  }

  beginFinish(): void {
    this.finalizing = true
  }

  private resetSpeech(): void {
    this.speaking = false
    this.speech = []
    this.speechSamples = 0
    this.voicedSamples = 0
    this.silenceSamples = 0
  }

  /**
   * The level that keeps an utterance going once it has started. People trail off at the end of a
   * sentence, so it is lower than the level that starts one, but always clear of the room's noise.
   */
  private keepThreshold(): number {
    const start = this.options.speechThreshold
    return Math.min(start, Math.max(start * 0.35, this.noise * 3))
  }

  private trackNoise(frame: Float32Array, level: number): void {
    this.blockEnergy += level * level * frame.length
    this.blockSamples += frame.length
    if (this.blockSamples < this.options.sampleRate * 0.1) return
    const block = Math.sqrt(this.blockEnergy / this.blockSamples)
    // Down at once, up slowly and never from speech itself, or a loud sentence would count as noise.
    if (block < this.noise) this.noise = block
    else if (block < this.options.speechThreshold) this.noise += (block - this.noise) * 0.01
    this.blockEnergy = 0
    this.blockSamples = 0
  }

  push(frame: Float32Array): VadEvent[] {
    const events: VadEvent[] = []
    const level = rms(frame)
    events.push({ type: 'level', rms: level })
    this.trackNoise(frame, level)

    const isSpeech = level >= (this.speaking ? this.keepThreshold() : this.options.speechThreshold)
    if (isSpeech) {
      if (!this.speaking) {
        this.speaking = true
        this.speech = this.preRoll
        this.speechSamples = this.preRollSamples
        this.preRoll = []
        this.preRollSamples = 0
      }
      this.speech.push(new Float32Array(frame))
      this.speechSamples += frame.length
      this.voicedSamples += frame.length
      this.silenceSamples = 0
      if (this.speechSamples >= this.hardLimit) {
        const utterance = this.splitSpeech()
        if (utterance) events.push({ type: 'utterance', pcm: utterance })
      }
      return events
    }

    if (!this.speaking) {
      this.preRoll.push(new Float32Array(frame))
      this.preRollSamples += frame.length
      const limit = Math.round(this.options.sampleRate * 0.12)
      while (this.preRollSamples > limit && this.preRoll.length) {
        const first = this.preRoll[0]!
        const remove = Math.min(first.length, this.preRollSamples - limit)
        if (remove === first.length) this.preRoll.shift()
        else this.preRoll[0] = first.slice(remove)
        this.preRollSamples -= remove
      }
      return events
    }

    this.speech.push(new Float32Array(frame))
    this.speechSamples += frame.length
    this.silenceSamples += frame.length
    const limit = this.speechSamples >= this.maxSpeech ? this.shortGap : this.silenceLimit
    if (this.silenceSamples >= limit) {
      const utterance = this.flushSpeech()
      if (utterance) events.push({ type: 'utterance', pcm: utterance })
    }
    return events
  }

  /** Remaining audio when the user stops — may be short trailing speech. */
  finish(): Float32Array | null {
    this.finalizing = true
    return this.flushSpeech()
  }

  /** Nonstop speech: send everything up to its quietest recent moment and carry on from there. */
  private splitSpeech(): Float32Array {
    const all = joinFrames(this.speech, this.speechSamples)
    const cut = quietestPoint(all, all.length - (LOOK_BACK_MS / 1000) * this.options.sampleRate, all.length, this.options.sampleRate)
    const rest = all.slice(cut)
    this.resetSpeech()
    this.speaking = true
    this.speech = [rest]
    this.speechSamples = rest.length
    this.voicedSamples = rest.length
    return all.slice(0, cut)
  }

  private flushSpeech(): Float32Array | null {
    const parts = this.speech
    const samples = this.speechSamples
    const voiced = this.voicedSamples
    this.resetSpeech()
    const minimum = this.finalizing
      ? Math.min(this.minSpeech, this.options.sampleRate * 0.04)
      : this.minSpeech
    if (voiced < minimum) return null
    return joinFrames(parts, samples)
  }
}

function joinFrames(parts: Float32Array[], samples: number): Float32Array {
  const out = new Float32Array(samples)
  let offset = 0
  for (const part of parts) {
    out.set(part, offset)
    offset += part.length
  }
  return out
}

/** The middle of the quietest 120 ms between two positions: the safest place to cut speech. */
export function quietestPoint(pcm: Float32Array, from: number, to: number, sampleRate: number): number {
  const step = Math.round(sampleRate * 0.02)
  const span = step * 6
  const first = Math.max(0, Math.round(from))
  const end = Math.min(pcm.length, Math.round(to))
  let best = end
  let lowest = Infinity
  for (let at = first; at + span <= end; at += step) {
    const level = rms(pcm.subarray(at, at + span))
    if (level < lowest) {
      lowest = level
      best = at + span / 2
    }
  }
  return best
}
