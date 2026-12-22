import { execFile } from 'node:child_process'
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { isNewerVersion } from '../shared/version'

/**
 * Only one S2Teasy runs at a time, and closing its window leaves it in the tray. Opening a newer
 * version while an older one is still there used to bring up the older window, so a fresh download
 * looked like it had never installed. The Windows installer does not help: it closes copies running
 * from its own folder, and a portable copy runs from a temporary one.
 *
 * The copy that holds the lock leaves its version here. 1.10.1 and earlier leave nothing.
 */
const file = (directory: string): string => join(directory, 'running.json')

export function markRunning(directory: string, version: string, pid = process.pid): void {
  try {
    writeFileSync(file(directory), JSON.stringify({ version, pid }), { mode: 0o600 })
  } catch {
    /* Only used to explain a second launch; the app works without it. */
  }
}

export function clearRunning(directory: string, pid = process.pid): void {
  if (readRunning(directory)?.pid === pid) rmSync(file(directory), { force: true })
}

function readRunning(directory: string): { version: string; pid: number } | null {
  try {
    const saved = JSON.parse(readFileSync(file(directory), 'utf8'))
    return typeof saved.version === 'string' && Number.isSafeInteger(saved.pid) && saved.pid > 0 ? saved : null
  } catch {
    return null
  }
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM'
  }
}

/** The running copy's version, or '' when it left none (1.10.1 or earlier, or a file from a crash). */
export function runningVersion(directory: string, isAlive: (pid: number) => boolean = alive): string {
  const saved = readRunning(directory)
  return saved && isAlive(saved.pid) ? saved.version : ''
}

/**
 * Whether a copy is open, without telling it. Asking for the single-instance lock makes that copy show
 * its window. On Windows the lock's holder keeps this file open, and it goes away with the process.
 */
export function isRunning(directory: string): boolean {
  return existsSync(join(directory, 'lockfile'))
}

export function isOlderCopy(running: string, current: string): boolean {
  return !running || isNewerVersion(current, running)
}

/** Stops every other process of this program: installed or portable, whatever folder it runs from. */
export function stopOtherCopiesScript(executableName: string, ownPid: number): string {
  if (!/^[\w .-]+\.exe$/i.test(executableName) || !Number.isSafeInteger(ownPid) || ownPid <= 0)
    throw new Error('Invalid process details.')
  // Our own helper processes (graphics, network) share the name; they are direct children of ours.
  return (
    `Get-CimInstance Win32_Process -Filter "Name='${executableName}'" | ` +
    `Where-Object { $_.ProcessId -ne ${ownPid} -and $_.ParentProcessId -ne ${ownPid} } | ` +
    `ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }`
  )
}

export function stopOtherCopies(executableName: string, ownPid = process.pid): Promise<void> {
  const powershell = join(
    process.env.SystemRoot ?? 'C:\\Windows',
    'System32',
    'WindowsPowerShell',
    'v1.0',
    'powershell.exe'
  )
  return new Promise((done) =>
    execFile(
      powershell,
      ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', stopOtherCopiesScript(executableName, ownPid)],
      { windowsHide: true, timeout: 20_000 },
      // Whether it worked shows in whether the lock comes free.
      () => done()
    )
  )
}

export async function waitForLock(request: () => boolean, tries = 40, pauseMs = 250): Promise<boolean> {
  for (let i = 0; i < tries; i++) {
    if (request()) return true
    await new Promise((next) => setTimeout(next, pauseMs))
  }
  return false
}
