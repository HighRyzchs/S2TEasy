import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { notesFor, releaseBody } from './release-notes.mjs'

const notes = `## New — v1.10.0

- a

---

## Beta ten — v1.10.0-beta.10

- ten

---

## Beta one — v1.10.0-beta.1

- one

### Detail

- more

---

## Fix — v1.7.2

- b

## Checks — included in v1.7.2

- c
`

describe('release notes for one version', () => {
  it('takes only that version, without the rule under it', () => {
    expect(notesFor('1.10.0', notes)).toBe('## New — v1.10.0\n\n- a')
    expect(notesFor('1.10.0-beta.1', notes)).toBe('## Beta one — v1.10.0-beta.1\n\n- one\n\n### Detail\n\n- more')
    expect(notesFor('1.10.0-beta.10', notes)).toBe('## Beta ten — v1.10.0-beta.10\n\n- ten')
  })

  it('reads Windows line endings and keeps every section of a version', () => {
    expect(notesFor('1.7.2', notes.replace(/\n/g, '\r\n'))).toBe(
      '## Fix — v1.7.2\n\n- b\n\n## Checks — included in v1.7.2\n\n- c'
    )
  })

  it('stops a release that has no notes', () => {
    expect(() => notesFor('1.9.9', notes)).toThrow('v1.9.9')
    expect(() => notesFor('1.10', notes)).toThrow()
  })

  it('has notes for the version in package.json', () => {
    const { version } = JSON.parse(readFileSync('package.json', 'utf8'))
    const file = version.includes('-') ? 'docs/BETA_NOTES.md' : 'docs/RELEASE_NOTES.md'
    const body = releaseBody(version, readFileSync(file, 'utf8'))
    expect(body).toContain(`S2Teasy-${version}-win-x64.exe`)
    expect(body.match(/^## /gm)).toHaveLength(1)
  })
})
