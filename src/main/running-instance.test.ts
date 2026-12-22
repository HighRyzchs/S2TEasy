import { spawn } from 'node:child_process'
import { copyFileSync, existsSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  clearRunning,
  isOlderCopy,
  isRunning,
  markRunning,
  runningVersion,
  stopOtherCopies,
  stopOtherCopiesScript,
  waitForLock
} from './running-instance'

const folder = (): string => mkdtempSync(join(tmpdir(), 's2t-running-'))

describe('the running copy', () => {
  it('reports the version of the copy that is open', () => {
    const dir = folder()
    markRunning(dir, '1.10.2')
    expect(runningVersion(dir)).toBe('1.10.2')
  })

  it('reports nothing for copies that leave no version, or a file left by a crash', () => {
    const dir = folder()
    expect(runningVersion(dir)).toBe('')
    markRunning(dir, '1.10.2', 4242)
    expect(runningVersion(dir, () => false)).toBe('')
    writeFileSync(join(dir, 'running.json'), '{"version":')
    expect(runningVersion(dir)).toBe('')
  })

  it('sees an open copy by its lock file, whatever its version', () => {
    const dir = folder()
    expect(isRunning(dir)).toBe(false)
    writeFileSync(join(dir, 'lockfile'), '')
    expect(isRunning(dir)).toBe(true)
  })

  it('clears only its own file', () => {
    const dir = folder()
    markRunning(dir, '1.11.0', 4242)
    clearRunning(dir, 1)
    expect(existsSync(join(dir, 'running.json'))).toBe(true)
    clearRunning(dir, 4242)
    expect(existsSync(join(dir, 'running.json'))).toBe(false)
  })

  it('replaces an older or unknown copy, never the same or a newer one', () => {
    expect(isOlderCopy('', '1.10.2')).toBe(true)
    expect(isOlderCopy('1.7.1', '1.10.2')).toBe(true)
    expect(isOlderCopy('1.11.0-beta.1', '1.11.0')).toBe(true)
    expect(isOlderCopy('1.10.2', '1.10.2')).toBe(false)
    expect(isOlderCopy('1.11.0', '1.10.2')).toBe(false)
  })
})

describe('replacing an older copy', () => {
  it('stops other copies by name but not itself or its helper processes', () => {
    const script = stopOtherCopiesScript('S2Teasy.exe', 321)
    expect(script).toContain(`"Name='S2Teasy.exe'"`)
    expect(script).toContain('$_.ProcessId -ne 321')
    expect(script).toContain('$_.ParentProcessId -ne 321')
  })

  it('refuses names and process ids that could change the command', () => {
    expect(() => stopOtherCopiesScript(`x' or Name='explorer.exe`, 321)).toThrow()
    expect(() => stopOtherCopiesScript('S2Teasy.exe', 0)).toThrow()
  })

  // Runs on Windows CI: two copies of one program in different folders, as with an installed and a portable S2Teasy.
  it.runIf(process.platform === 'win32')('closes a copy in another folder and keeps itself', async () => {
    const name = `s2t-copy-${process.pid}.exe`
    const start = (): ReturnType<typeof spawn> => {
      const exe = join(folder(), name)
      copyFileSync(process.execPath, exe)
      return spawn(exe, ['-e', 'setTimeout(() => {}, 60000)'], { stdio: 'ignore', windowsHide: true })
    }
    const ours = start()
    const old = start()
    try {
      const closed = new Promise((done) => old.once('exit', () => done('closed')))
      await Promise.all([ours, old].map((copy) => new Promise((ready) => copy.once('spawn', ready))))
      await stopOtherCopies(name, ours.pid)
      expect(await Promise.race([closed, new Promise((late) => setTimeout(late, 5000, 'still open'))])).toBe('closed')
      expect(ours.exitCode).toBeNull()
    } finally {
      ours.kill()
      old.kill()
    }
  }, 40_000)

  it('waits for the lock to come free and gives up if it never does', async () => {
    let asked = 0
    expect(await waitForLock(() => ++asked === 3, 5, 1)).toBe(true)
    expect(asked).toBe(3)
    expect(await waitForLock(() => false, 3, 1)).toBe(false)
  })
})
