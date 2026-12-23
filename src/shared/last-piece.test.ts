import { describe, expect, it } from 'vitest'
import { joinWavs, wavSeconds, wordsAfter } from './last-piece'
import { bytesToBase64, encodeWav } from './wav'

const wav = (seconds: number, level: number) =>
  bytesToBase64(encodeWav(new Float32Array(16_000 * seconds).fill(level), 16_000))

describe('the last short piece of a take', () => {
  it('keeps only the words after what the piece before already gave', () => {
    expect(wordsAfter('native preachers of the first or second.', 'Native preachers of the first or second Christian generation.')).toBe(
      'Christian generation.'
    )
  })

  it('does not repeat a word the cut had clipped', () => {
    expect(wordsAfter('believe that those whose heart', 'believe that those whose hearts still trembled')).toBe('still trembled')
  })

  it('keeps a repeated phrase that was really said again', () => {
    expect(wordsAfter('we said no and then', 'We said no, and then we said no.')).toBe('we said no.')
  })

  it('keeps a word rather than losing it when the earlier piece ended on a wrong one', () => {
    expect(wordsAfter('send it over to the bank', 'send it over to the team tomorrow')).toBe('team tomorrow')
  })

  it('gives nothing new when the engine heard nothing new, and null when the texts do not line up', () => {
    expect(wordsAfter('hello there my friend', 'Hello there, my friend.')).toBe('')
    expect(wordsAfter('hello there my friend', 'completely different sentence altogether')).toBeNull()
    expect(wordsAfter('', 'anything')).toBeNull()
  })

  it('joins two recordings into one valid file', () => {
    const joined = joinWavs(wav(2, 0.25), wav(1, 0.5))
    const bytes = Buffer.from(joined, 'base64')
    expect(wavSeconds(joined)).toBe(3)
    expect(bytes.toString('ascii', 0, 4)).toBe('RIFF')
    expect(bytes.readUInt32LE(4)).toBe(bytes.length - 8)
    expect(bytes.readUInt32LE(40)).toBe(bytes.length - 44)
    expect(bytes.readInt16LE(44)).toBeLessThan(bytes.readInt16LE(44 + 2 * 16_000 * 2))
  })
})
