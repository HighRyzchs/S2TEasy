// Writes the notes for one version, so a release page shows that version and not the whole history.
// Usage: node scripts/release-notes.mjs <version> <output file>
import { readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const REPO = 'https://github.com/HighRyzchs/S2TEasy'

/** The "## … v<version>" section(s) of a notes file, without the rule that separates versions. */
export function notesFor(version, markdown) {
  // "v1.10.0" must not match "v1.10.0-beta.1", nor "v1.10.0-beta.1" match "v1.10.0-beta.10".
  const heading = new RegExp(`\\bv${version.replace(/[.+]/g, '\\$&')}(?![\\w-]|\\.\\d)`)
  const sections = markdown
    .replace(/\r\n/g, '\n')
    .split(/^(?=## )/m)
    .filter((section) => section.startsWith('## ') && heading.test(section.split('\n', 1)[0]))
    .map((section) => section.trim().replace(/\n+-{3,}$/, '').trim())
  if (!sections.length) throw new Error(`No "## … v${version}" section in the release notes. Add one before releasing.`)
  return sections.join('\n\n')
}

export function releaseBody(version, markdown) {
  const beta = version.includes('-')
  const download = beta
    ? `**Download:** \`S2Teasy-${version}-win-x64.exe\` below.`
    : `**Download:** \`S2Teasy-${version}-win-x64.exe\` below (the installer), or \`S2Teasy-${version}-portable.exe\` to run without installing.`
  const file = beta ? 'BETA_NOTES.md' : 'RELEASE_NOTES.md'
  return `${download} Quit any S2Teasy that is already running first: right-click its icon in the system tray → **Quit**.

${notesFor(version, markdown)}

[Notes for earlier versions](${REPO}/blob/main/docs/${file})
`
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [version, output] = process.argv.slice(2)
  if (!version || !output) throw new Error('Usage: node scripts/release-notes.mjs <version> <output file>')
  const source = version.includes('-') ? 'docs/BETA_NOTES.md' : 'docs/RELEASE_NOTES.md'
  writeFileSync(output, releaseBody(version, readFileSync(source, 'utf8')))
  console.log(`Wrote the ${version} notes from ${source}.`)
}
