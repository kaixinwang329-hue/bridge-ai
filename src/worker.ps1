param(
  [string]$LogPath = ""
)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Console]::InputEncoding = [System.Text.UTF8Encoding]::new($false)
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)

$script:App = $null
$script:Launched = $false
$script:PrevUIL = $null

function Write-Log([string]$Message) {
  if ($LogPath) {
    try { Add-Content -LiteralPath $LogPath -Value ("[{0}] {1}" -f (Get-Date -Format 'HH:mm:ss'), $Message) -Encoding utf8 } catch {}
  }
}

function Write-Err([string]$Message) {
  try { [Console]::Error.WriteLine($Message) } catch {}
  Write-Log "ERR $Message"
}

function Restore-UIL {
  if ($script:App -and $null -ne $script:PrevUIL) {
    try {
      $script:App.DoJavaScript('app.userInteractionLevel = ' + $script:PrevUIL + ';') | Out-Null
    } catch {}
  }
  $script:PrevUIL = $null
}

function Send-Json($Object) {
  $json = $Object | ConvertTo-Json -Compress -Depth 20
  [Console]::Out.WriteLine($json)
  [Console]::Out.Flush()
}

function Get-AiProcesses {
  @(Get-Process -Name Illustrator -ErrorAction SilentlyContinue)
}

function Add-Win32 {
  if (-not ('AiBridge.Win32' -as [type])) {
    Add-Type -Namespace AiBridge -Name Win32 -MemberDefinition @'
[System.Runtime.InteropServices.DllImport("user32.dll")]
public static extern bool ShowWindow(System.IntPtr hWnd, int nCmdShow);
'@
  }
}

function Hide-AiWindow {
  try {
    Add-Win32
    for ($i = 0; $i -lt 30; $i++) {
      $p = Get-AiProcesses | Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1
      if ($p) {
        [AiBridge.Win32]::ShowWindow($p.MainWindowHandle, 6) | Out-Null
        Write-Log "minimized window pid=$($p.Id)"
        return
      }
      Start-Sleep -Milliseconds 500
    }
  } catch {
    Write-Log "minimize failed: $($_.Exception.Message)"
  }
}

function Ensure-App {
  if ($script:App) { return }

  $existing = @(Get-AiProcesses).Count
  $script:Launched = ($existing -eq 0)
  Write-Log "ensure: existing=$existing launched=$($script:Launched)"

  $lastError = $null
  for ($i = 1; $i -le 3; $i++) {
    try {
      $script:App = New-Object -ComObject Illustrator.Application
      $lastError = $null
      break
    } catch {
      $lastError = $_.Exception
      Write-Err "COM launch attempt ${i} failed: $($_.Exception.Message)"
      Start-Sleep -Seconds 4
    }
  }
  if (-not $script:App) {
    throw "Cannot start Adobe Illustrator 2022 via COM: $($lastError.Message)"
  }

  try {
    try {
      $script:PrevUIL = [int]$script:App.DoJavaScript('app.userInteractionLevel;')
    } catch {
      $script:PrevUIL = $null
    }
    $script:App.DoJavaScript('app.userInteractionLevel = UserInteractionLevel.DONTDISPLAYALERTS;') | Out-Null
  } catch {
    Write-Log "UIL setup failed: $($_.Exception.Message)"
  }
  if ($script:Launched) { Hide-AiWindow }
  Write-Log "attached to Illustrator"
}

function Invoke-Jsx([string]$Code) {
  if (-not $script:App) { Ensure-App }
  return $script:App.DoJavaScript($Code)
}

function Close-AllDocuments {
  try {
    $js = @'
for (var i = app.documents.length - 1; i >= 0; i--) {
  try { app.documents[i].close(SaveOptions.DONOTSAVECHANGES); } catch (e) {}
}
'ok';
'@
    Invoke-Jsx $js | Out-Null
    return $true
  } catch {
    Write-Err "close all failed: $($_.Exception.Message)"
    return $false
  }
}

function Quit-App([bool]$Force) {
  if (-not $script:App -and $Force -and @(Get-AiProcesses).Count -gt 0) {
    try { $script:App = New-Object -ComObject Illustrator.Application } catch {}
  }
  if (-not $script:App) {
    return @{ quit = $false; reason = "not attached" }
  }
  $shouldQuit = $script:Launched -or $Force
  Restore-UIL
  if (-not $shouldQuit) {
    try { [System.Runtime.InteropServices.Marshal]::ReleaseComObject($script:App) | Out-Null } catch {}
    $script:App = $null
    return @{ quit = $false; reason = "Illustrator was already running; left it open (pass force=true to quit)" }
  }

  Close-AllDocuments | Out-Null
  try { $script:App.Quit() } catch { Write-Err "Quit() failed: $($_.Exception.Message)" }
  Start-Sleep -Seconds 2
  for ($i = 0; $i -lt 15; $i++) {
    if (@(Get-AiProcesses).Count -eq 0) { break }
    Start-Sleep -Seconds 1
  }
  $remaining = @(Get-AiProcesses).Count
  if ($remaining -gt 0) {
    try {
      Get-AiProcesses | Stop-Process -Force -ErrorAction SilentlyContinue
      Write-Log "force killed $remaining Illustrator process(es)"
    } catch {}
  }
  try { [System.Runtime.InteropServices.Marshal]::ReleaseComObject($script:App) | Out-Null } catch {}
  $script:App = $null
  return @{ quit = $true; forced = ($remaining -gt 0); launched = $script:Launched }
}

function Handle-Request($Req) {
  $id = $Req.id
  try {
    switch ([string]$Req.cmd) {
      'ping' {
        Send-Json @{ id = $id; ok = $true; result = @{ pong = $true; pid = $PID } }
        return
      }
      'status' {
        $count = @(Get-AiProcesses).Count
        $attached = [bool]$script:App
        if (-not $attached -and $count -gt 0) {
          try {
            $script:App = New-Object -ComObject Illustrator.Application
            $attached = $true
            $script:Launched = $false
            Write-Log "status attached to existing Illustrator"
          } catch {
            Write-Log "status attach failed: $($_.Exception.Message)"
          }
        }
        Send-Json @{ id = $id; ok = $true; result = @{
          running = ($count -gt 0); attached = $attached; processes = $count;
          launchedByBridge = $script:Launched; pwsh = $PSVersionTable.PSVersion.ToString()
        } }
        return
      }
      'ensure' {
        Ensure-App
        Send-Json @{ id = $id; ok = $true; result = @{
          launched = $script:Launched; attached = $true;
          processes = @(Get-AiProcesses).Count
        } }
        return
      }
      'eval' {
        if (-not $script:App) { Ensure-App }
        $code = [string]$Req.params.code
        if (-not $code) { throw "eval requires params.code" }
        $value = Invoke-Jsx $code
        if ($null -eq $value) { $value = 'null' }
        Send-Json @{ id = $id; ok = $true; result = @{ value = [string]$value } }
        return
      }
      'quit' {
        $force = $false
        try { $force = [bool]$Req.params.force } catch {}
        $r = Quit-App $force
        Send-Json @{ id = $id; ok = $true; result = $r }
        return
      }
      'shutdown' {
        Restore-UIL
        if ($script:App) {
          try { [System.Runtime.InteropServices.Marshal]::ReleaseComObject($script:App) | Out-Null } catch {}
          $script:App = $null
        }
        Send-Json @{ id = $id; ok = $true; result = @{ bye = $true } }
        exit 0
      }
      default {
        throw "unknown worker command: $($Req.cmd)"
      }
    }
  } catch {
    Send-Json @{ id = $id; ok = $false; error = $_.Exception.Message }
  }
}

Write-Log "worker started pid=$PID"
while ($true) {
  $line = [Console]::In.ReadLine()
  if ($null -eq $line) { break }
  if ($line.Trim().Length -eq 0) { continue }
  $req = $null
  try {
    $req = $line | ConvertFrom-Json
  } catch {
    Send-Json @{ id = $null; ok = $false; error = "bad json request: $($_.Exception.Message)" }
    continue
  }
  Handle-Request $req
}

if ($script:App) {
  try { [System.Runtime.InteropServices.Marshal]::ReleaseComObject($script:App) | Out-Null } catch {}
  $script:App = $null
}
Write-Log "worker exiting"
