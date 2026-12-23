import { normalizeTranscript } from './transcript'

/**
 * The end of a take is often a second or two of speech cut off from the sentence it belongs to. Speech
 * engines guess at such a clip or return nothing, so it is sent together with the piece before it, and
 * only the words that piece didn't already give are kept.
 */
export const SHORT_PIECE_SECONDS = 3
/** Whisper-style engines hear 30 s at most. */
export const MAX_JOINED_SECONDS = 29

const HEADER = 44
const BYTES_PER_SECOND = 32_000

/** Seconds of speech in one of the recorder's WAV files (16 kHz, 16-bit, mono). */
export function wavSeconds(wavBase64: string): number {
  return Math.max(0, Buffer.from(wavBase64, 'base64').length - HEADER) / BYTES_PER_SECOND
}

export function joinWavs(first: string, second: string): string {
  const a = Buffer.from(first, 'base64')
  const b = Buffer.from(second, 'base64')
  const joined = Buffer.concat([a, b.subarray(HEADER)])
  joined.writeUInt32LE(joined.length - 8, 4)
  joined.writeUInt32LE(joined.length - HEADER, 40)
  return joined.toString('base64')
}

const key = (word: string) => word.toLocaleLowerCase().replace(/[^\p{L}\p{N}']+/gu, '')

/** 0 for the same word, 1 for nothing in common; "heart" and "hearts" are close. */
function difference(a: string, b: string): number {
  if (a === b) return 0
  let row = Array.from({ length: b.length + 1 }, (_, i) => i)
  for (let i = 1; i <= a.length; i++) {
    const next = [i]
    for (let j = 1; j <= b.length; j++)
      next[j] = Math.min(row[j]! + 1, next[j - 1]! + 1, row[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1))
    row = next
  }
  return row[b.length]! / Math.max(a.length, b.length, 1)
}

/**
 * The words of `joined` that come after what `before` already said, or null when the two don't line up
 * well enough to tell. When it is a close call, a word is kept rather than lost.
 */
export function wordsAfter(before: string, joined: string): string | null {
  const said = normalizeTranscript(before).split(' ').filter((word) => key(word))
  const heard = normalizeTranscript(joined).split(' ').filter(Boolean)
  if (!said.length || !heard.length) return null
  // Edit distance of everything already said against every possible start of the joined text.
  let row = heard.reduce<number[]>((costs, word) => [...costs, costs.at(-1)! + (key(word) ? 1 : 0)], [0])
  for (const word of said) {
    const next = [row[0]! + 1]
    for (let j = 1; j <= heard.length; j++) {
      const other = key(heard[j - 1]!)
      next[j] = other
        ? Math.min(row[j]! + 1, next[j - 1]! + 1, row[j - 1]! + difference(key(word), other))
        : next[j - 1]!
    }
    row = next
  }
  let end = 0
  for (let j = 1; j <= heard.length; j++) if (row[j]! < row[end]! - 1e-9) end = j
  if (row[end]! > said.length * 0.35) return null
  return heard.slice(end).join(' ')
}
