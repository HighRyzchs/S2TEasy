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
Add-Type -AssemblyName System.Windows.Forms, System.Drawing, UIAutomationClient, UIAutomationTypes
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
Start-Process $NewFile
foreach ($at in 8, 20, 35) { Start-Sleep $(if ($at -eq 8) { 8 } elseif ($at -eq 20) { 12 } else { 15 }); Snap "3-new-after-${at}s" }

$prompt = [Win]::All() | Where-Object { $_.Class -eq '#32770' -and $_.Title -eq 'S2Teasy' } | Select-Object -First 1
$promptWasInFront = $false
if ($prompt) {
  $promptWasInFront = $prompt.Front
  Write-Host "PROMPT shown, in front: $($prompt.Front)"
  $root = [Windows.Automation.AutomationElement]::FromHandle($prompt.Handle)
  $buttons = $root.FindAll('Descendants', (New-Object Windows.Automation.PropertyCondition([Windows.Automation.AutomationElement]::ControlTypeProperty, [Windows.Automation.ControlType]::Button)))
  $button = $buttons | Where-Object { $_.Current.Name -like 'Close it and use*' } | Select-Object -First 1
  Write-Host "Buttons: $(($buttons | ForEach-Object { $_.Current.Name }) -join ' | ')"
  if ($button) { $button.GetCurrentPattern([Windows.Automation.InvokePattern]::Pattern).Invoke() }
} else { Write-Host 'NO PROMPT' }
Start-Sleep 15
Snap '4-end'

$main = @(Copies | Where-Object { $_.Kind -eq 'main' -and $_.Path -like '*\S2Teasy.exe' })
$wrong = @($main | Where-Object { $_.Version -notlike "$NewVersion*" })
$shown = & $appWindow
$ok = $main.Count -gt 0 -and $wrong.Count -eq 0 -and $shown -and ($main.Id -contains $shown.Pid)
Write-Host "RESULT old=$Old new=$New prompt=$([bool]$prompt) promptInFront=$promptWasInFront onlyNewRuns=$($wrong.Count -eq 0) newWindowShown=$ok"
if (-not $ok) { throw "Opening $NewVersion did not end with $NewVersion on screen." }
if ($prompt -and -not $promptWasInFront) { throw 'The prompt was hidden behind another window.' }
