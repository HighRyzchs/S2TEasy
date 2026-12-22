# Opens a real older S2Teasy, sends it to the tray, opens a newer one and records what a person would see.
# Disposable Windows CI only: it installs S2Teasy and closes every copy of it.
param(
  [Parameter(Mandatory)][ValidateSet('portable', 'installed')][string]$Old,
  [Parameter(Mandatory)][ValidateSet('installer', 'portable')][string]$New,
  [Parameter(Mandatory)][string]$NewVersion,
  [string]$NewFile = '',
  [string]$OldVersion = '1.7.2'
)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
if ($env:GITHUB_ACTIONS -ne 'true') { throw 'Disposable Windows CI only.' }
$out = Join-Path (Get-Location) 'release\old-copy'
New-Item -ItemType Directory -Force $out | Out-Null
Add-Type -AssemblyName System.Windows.Forms, System.Drawing
Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;
public class Win {
  public IntPtr Handle; public string Title; public string Class; public uint Pid; public string Rect; public bool Front;
  delegate bool EnumProc(IntPtr h, IntPtr l);
  [StructLayout(LayoutKind.Sequential)] struct RECT { public int L, T, R, B; }
  [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc p, IntPtr l);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] static extern bool PostMessage(IntPtr h, uint m, IntPtr w, IntPtr l);
  public static void Close(IntPtr h) { PostMessage(h, 0x0010, IntPtr.Zero, IntPtr.Zero); }
  public static void Ok(IntPtr h) { PostMessage(h, 0x0111, (IntPtr)1, IntPtr.Zero); }
  // Visible titled windows, topmost first.
  public static List<Win> All() {
    var list = new List<Win>(); var front = GetForegroundWindow();
    EnumWindows((h, l) => {
      if (!IsWindowVisible(h)) return true;
      var t = new StringBuilder(300); GetWindowText(h, t, 300); if (t.Length == 0) return true;
      var c = new StringBuilder(200); GetClassName(h, c, 200);
      uint pid; GetWindowThreadProcessId(h, out pid); RECT r; GetWindowRect(h, out r);
      list.Add(new Win { Handle = h, Title = t.ToString(), Class = c.ToString(), Pid = pid, Front = h == front,
        Rect = r.L + "," + r.T + " " + (r.R - r.L) + "x" + (r.B - r.T) });
      return true;
    }, IntPtr.Zero);
    return list;
  }
}
'@

function Copies {
  Get-CimInstance Win32_Process | Where-Object { $_.Name -like 'S2Teasy*' } | ForEach-Object {
    $kind = if ($_.CommandLine -match '--type=([\w-]+)') { $Matches[1] } else { 'main' }
    $version = try { [Diagnostics.FileVersionInfo]::GetVersionInfo($_.ExecutablePath).ProductVersion } catch { '?' }
    [pscustomobject]@{ Id = $_.ProcessId; Parent = $_.ParentProcessId; Kind = $kind; Version = $version; Path = $_.ExecutablePath }
  }
}
function Snap([string]$name) {
  $bounds = [Windows.Forms.Screen]::PrimaryScreen.Bounds
  $image = New-Object Drawing.Bitmap $bounds.Width, $bounds.Height
  $graphics = [Drawing.Graphics]::FromImage($image)
  try { $graphics.CopyFromScreen($bounds.Location, [Drawing.Point]::Empty, $bounds.Size); $image.Save((Join-Path $out "$name.png")) }
  catch { Write-Host "No screenshot: $_" } finally { $graphics.Dispose(); $image.Dispose() }
  Write-Host "=== $name"
  Write-Host '  windows, topmost first:'
  [Win]::All() | ForEach-Object { Write-Host ("    {0}[{1}] '{2}' {3} pid {4}" -f $(if ($_.Front) { '* ' } else { '  ' }), $_.Class, $_.Title, $_.Rect, $_.Pid) }
  Write-Host "  lock file: $(Test-Path (Join-Path $env:APPDATA 's2teasy\lockfile'))"
  Write-Host '  main processes:'
  Copies | Where-Object Kind -eq 'main' | ForEach-Object { Write-Host ("    {0} (parent {1}) v{2} {3}" -f $_.Id, $_.Parent, $_.Version, $_.Path) }
}
function Fetch([string]$version, [string]$suffix) {
  $file = Join-Path $env:RUNNER_TEMP "S2Teasy-$version-$suffix.exe"
  if (-not (Test-Path $file)) { Invoke-WebRequest "https://github.com/HighRyzchs/S2TEasy/releases/download/v$version/S2Teasy-$version-$suffix.exe" -OutFile $file }
  $file
}
function Wait-Until([scriptblock]$test, [int]$seconds) {
  $end = (Get-Date).AddSeconds($seconds)
  while ((Get-Date) -lt $end) { $value = & $test; if ($value) { return $value }; Start-Sleep -Milliseconds 400 }
}
$installed = Join-Path $env:LOCALAPPDATA 'Programs\s2teasy\S2Teasy.exe'
$appWindow = { [Win]::All() | Where-Object { $_.Title -eq 'S2Teasy' -and $_.Class -eq 'Chrome_WidgetWin_1' } | Select-Object -First 1 }

if ($Old -eq 'portable') { Start-Process (Fetch $OldVersion 'portable') }
else { Start-Process (Fetch $OldVersion 'win-x64') -ArgumentList '/S' -Wait; Start-Process $installed }
$window = Wait-Until $appWindow 60
if (-not $window) { Snap '0-old-never-opened'; throw 'The old copy did not open.' }
Start-Sleep 3
Snap '1-old-open'
[Win]::Close($window.Handle)
Start-Sleep 2
Snap '2-old-in-tray'

if (-not $NewFile) { $NewFile = Fetch $NewVersion $(if ($New -eq 'installer') { 'win-x64' } else { 'portable' }) }
$oldId = $window.Pid
Start-Process $NewFile
$oldCameBack = $false; $asked = $false; $shown = $null
$end = (Get-Date).AddSeconds(90)
while (-not $shown -and (Get-Date) -lt $end) {
  foreach ($w in [Win]::All()) {
    if ($w.Title -eq 'S2Teasy' -and $w.Class -eq 'Chrome_WidgetWin_1') { if ($w.Pid -eq $oldId) { $oldCameBack = $true } else { $shown = $w } }
    # The app itself must not ask; the installer may ask to close a copy in its own folder.
    if ($w.Title -eq 'S2Teasy' -and $w.Class -eq '#32770' -and -not $asked) { $asked = $true; Snap '3-app-asked' }
    if ($w.Title -eq 'S2Teasy Setup' -and $w.Class -eq '#32770') { Write-Host 'Installer asked to close the open copy: OK'; Start-Sleep 1; [Win]::Ok($w.Handle) }
  }
  Start-Sleep -Milliseconds 300
}
Start-Sleep 3
Snap '4-new-open'
# Windows PowerShell gives a single result no Count, so callers wrap this in @().
function Main-Ids { Copies | Where-Object { $_.Kind -eq 'main' -and $_.Path -like '*\S2Teasy.exe' } }
$main = @(Main-Ids)
$onlyNew = $main.Count -eq 1 -and $main[0].Version -like "$NewVersion*" -and $shown -and $shown.Pid -eq $main[0].Id

# Opening the same version again shows the copy that is open; it must not replace it.
$again = $false
if ($onlyNew) {
  [Win]::Close($shown.Handle)
  Start-Sleep 2
  Start-Process $main[0].Path
  $back = Wait-Until $appWindow 20
  Start-Sleep 3
  $now = @(Main-Ids)
  $again = $back -and $now.Count -eq 1 -and $now[0].Id -eq $main[0].Id
  Snap '5-same-version-again'
}
Write-Host "RESULT old=$OldVersion $Old new=$NewVersion $New onlyNewRuns=$onlyNew oldWindowCameBack=$oldCameBack appAsked=$asked sameVersionKeepsCopy=$again"
if (-not $onlyNew) { throw "Opening $NewVersion did not end with only $NewVersion on screen." }
if ($oldCameBack) { throw 'The older window came back before the new one opened.' }
if ($asked) { throw 'The app asked a question instead of opening.' }
if (-not $again) { throw 'Opening the same version again did not keep the open copy.' }
