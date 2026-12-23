import { describe, expect, it } from 'vitest'
import { EnergyVad, vadFromSensitivity } from './vad'

function frame(level: number, n = 320): Float32Array {
  return new Float32Array(n).fill(level)
}

describe('EnergyVad', () => {
  it('keeps a short final word even when the capture tail triggers a silence flush', () => {
    const vad = new EnergyVad()
    vad.push(frame(0, 3200))
    vad.push(frame(0.3, 960))
    vad.beginFinish()
    const emitted = vad.push(frame(0, 9600)).filter((event) => event.type === 'utterance')
    expect(emitted).toHaveLength(1)
    if (emitted[0]?.type === 'utterance') expect(emitted[0].pcm.length).toBe(1920 + 960 + 9600)
    expect(vad.finish()).toBeNull()
    vad.reset()
    vad.push(frame(0.3, 80))
    expect(vad.finish()).toBeNull()
  })

  it('emits an utterance after speech then silence', () => {
    const vad = new EnergyVad({
      sampleRate: 16_000,
      speechThreshold: 0.05,
      silenceMs: 50,
      minSpeechMs: 20,
      maxUtteranceMs: 5000
    })
    const events = [
      ...vad.push(frame(0.2, 800)),
      ...vad.push(frame(0.2, 800)),
      ...vad.push(frame(0, 800)),
      ...vad.push(frame(0, 800))
    ]
    const utterances = events.filter((e) => e.type === 'utterance')
    expect(utterances).toHaveLength(1)
    if (utterances[0]?.type === 'utterance') {
      expect(utterances[0].pcm.length).toBeGreaterThan(800)
    }
  })

  it('ignores clicks shorter than minSpeechMs', () => {
    const vad = new EnergyVad({
      sampleRate: 16_000,
      speechThreshold: 0.05,
      silenceMs: 20,
      minSpeechMs: 200,
      maxUtteranceMs: 5000
    })
    const events = [...vad.push(frame(0.4, 80)), ...vad.push(frame(0, 800))]
    expect(events.filter((e) => e.type === 'utterance')).toHaveLength(0)
  })

  it('makes high sensitivity easier to trigger than low', () => {
    expect(vadFromSensitivity('high').speechThreshold).toBeLessThan(
      vadFromSensitivity('low').speechThreshold
    )
  })

  it('flushes leftover speech on finish', () => {
    const vad = new EnergyVad({
      sampleRate: 16_000,
      speechThreshold: 0.05,
      silenceMs: 400,
      minSpeechMs: 20,
      maxUtteranceMs: 9000
    })
    vad.push(frame(0.3, 1600))
    const leftover = vad.finish()
    expect(leftover?.length).toBe(1600)
  })
  it('does not let trailing silence turn a brief click into sufficient speech', () => {
    const vad = new EnergyVad({ sampleRate: 16000, minSpeechMs: 180, silenceMs: 550 })
    const events = [...vad.push(frame(0.4, 128)), ...vad.push(frame(0, 9000))]
    expect(events.filter((event) => event.type === 'utterance')).toHaveLength(0)
  })

  const pushAll = (vad: EnergyVad, pcm: Float32Array) => {
    const pieces: Float32Array[] = []
    for (let i = 0; i < pcm.length; i += 160)
      for (const event of vad.push(pcm.slice(i, i + 160))) if (event.type === 'utterance') pieces.push(event.pcm)
    const rest = vad.finish()
    if (rest) pieces.push(rest)
    return pieces
  }
  /** Seconds of sound at a level, as [seconds, level] pairs. */
  const sound = (...parts: [number, number][]) => {
    const all = parts.flatMap(([seconds, level]) => Array<number>(Math.round(seconds * 16_000)).fill(level))
    return Float32Array.from(all)
  }

  it('never cuts nonstop speech in the middle of a word at 15 seconds', () => {
    // A word every 0.5 s with 60 ms between words: no gap is long enough to be a pause.
    const words = Array.from({ length: 60 }, () => [[0.44, 0.2], [0.06, 0.001]] as [number, number][]).flat()
    const pcm = sound(...words)
    const pieces = pushAll(new EnergyVad(), pcm)
    expect(pieces.length).toBeGreaterThan(1)
    expect(pieces.reduce((n, piece) => n + piece.length, 0)).toBe(pcm.length)
    let at = 0
    for (const piece of pieces.slice(0, -1)) {
      expect(piece.length / 16_000).toBeLessThanOrEqual(24.1)
      at += piece.length
      expect(pcm[at]).toBeCloseTo(0.001)
    }
  })

  it('ends a long utterance at the next short gap instead of waiting for a full pause', () => {
    const pieces = pushAll(new EnergyVad(), sound([16, 0.2], [0.2, 0], [2, 0.2]))
    expect(pieces.map((piece) => Math.round(piece.length / 16_000))).toEqual([16, 2])
  })

  it('keeps words that trail off below the starting level, but not room noise', () => {
    const quietEnd = pushAll(new EnergyVad(), sound([1, 0.001], [2, 0.1], [1.5, 0.005], [0.2, 0.001]))
    expect(quietEnd).toHaveLength(1)
    expect(quietEnd[0]!.length / 16_000).toBeGreaterThan(3.5)
    const noisyRoom = pushAll(new EnergyVad(), sound([1, 0.005], [2, 0.1], [3, 0.005]))
    expect(noisyRoom).toHaveLength(1)
    expect(noisyRoom[0]!.length / 16_000).toBeLessThan(2.8)
  })
})
