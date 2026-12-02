param(
  [string]$LogPath = "",
  [switch]$NoRun
)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Console]::InputEncoding = [System.Text.UTF8Encoding]::new($false)
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)

$script:App = $null
$script:Launched = $false
$script:PrevUIL = $null
$script:OwnedProcesses = @{}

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

function Convert-AiBoolean {
  param(
    [object]$Value,
    [string]$Name,
    [bool]$DefaultValue = $false
  )
  if ($null -eq $Value) { return $DefaultValue }
  if ($Value -is [bool]) { return [bool]$Value }
  $text = ([string]$Value).Trim().ToLowerInvariant()
  if ($text -eq 'true') { return $true }
  if ($text -eq 'false') { return $false }
  throw "$Name must be true or false"
}

function Get-AiRequestBoolean {
  param(
    [object]$Params,
    [string]$Name,
    [bool]$DefaultValue = $false
  )
  $value = $null
  if ($null -ne $Params) {
    $property = $Params.PSObject.Properties[$Name]
    if ($null -ne $property) { $value = $property.Value }
  }
  return Convert-AiBoolean $value $Name $DefaultValue
}

function Get-AiProcesses {
  @(Get-Process -Name Illustrator -ErrorAction SilentlyContinue)
}

function Get-AiProcessIdentity {
  param([object]$Process)
  if ($null -eq $Process) { return $null }
  try {
    return [pscustomobject]@{
      Id = [int]$Process.Id
      StartTimeUtcTicks = [long]$Process.StartTime.ToUniversalTime().Ticks
    }
  } catch {
    return $null
  }
}

function Add-AiOwnedProcess {
  param([object]$Process)
  $identity = Get-AiProcessIdentity $Process
  if ($null -eq $identity) { return }
  $script:OwnedProcesses[[string]$identity.Id] = $identity
}

function Register-NewAiProcesses {
  param([int[]]$ExistingIds)
  if ($null -eq $ExistingIds) { $ExistingIds = @() }
  foreach ($process in Get-AiProcesses) {
    if ($ExistingIds -notcontains [int]$process.Id) {
      Add-AiOwnedProcess $process
    }
  }
}

function Get-AiOwnedProcesses {
  $owned = @()
  foreach ($key in @($script:OwnedProcesses.Keys)) {
    $identity = $script:OwnedProcesses[$key]
    $process = Get-Process -Id $identity.Id -ErrorAction SilentlyContinue
    $current = Get-AiProcessIdentity $process
    if ($null -eq $current -or $current.StartTimeUtcTicks -ne $identity.StartTimeUtcTicks) {
      $script:OwnedProcesses.Remove($key)
      continue
    }
    $owned += $process
  }
  return $owned
}

function Stop-AiOwnedProcesses {
  $stopped = 0
  foreach ($process in @(Get-AiOwnedProcesses)) {
    $expected = Get-AiProcessIdentity $process
    if ($null -eq $expected) { continue }

    # Re-read immediately before killing so a reused PID is never targeted.
    $currentProcess = Get-Process -Id $expected.Id -ErrorAction SilentlyContinue
    $current = Get-AiProcessIdentity $currentProcess
    if ($null -eq $current -or $current.StartTimeUtcTicks -ne $expected.StartTimeUtcTicks) {
      $script:OwnedProcesses.Remove([string]$expected.Id)
      continue
    }

    try {
      Stop-Process -Id $current.Id -Force -ErrorAction Stop
      $stopped++
      Write-Log "force-stopped owned Illustrator pid=$($current.Id)"
    } catch {
      Write-Err "failed to stop owned Illustrator pid=$($current.Id): $($_.Exception.Message)"
    }
  }
  return $stopped
}

function Clear-AiProcessOwnership {
  $script:OwnedProcesses.Clear()
  $script:Launched = $false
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
      $p = @(Get-AiOwnedProcesses) | Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1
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

  $existingIds = @(Get-AiProcesses | ForEach-Object { [int]$_.Id })
  $script:Launched = ($existingIds.Count -eq 0)
  Write-Log "ensure: existing=$($existingIds.Count) launched=$($script:Launched)"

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

  Register-NewAiProcesses $existingIds
  if ($script:Launched -and @(Get-AiOwnedProcesses).Count -eq 0) {
    for ($i = 0; $i -lt 10; $i++) {
      Start-Sleep -Milliseconds 250
      Register-NewAiProcesses $existingIds
      if (@(Get-AiOwnedProcesses).Count -gt 0) { break }
    }
  }
  Write-Log "ensure: owned=$(@(Get-AiOwnedProcesses).Count)"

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
  $launchedByBridge = [bool]$script:Launched
  if (-not $script:App -and $Force -and @(Get-AiProcesses).Count -gt 0) {
    try { $script:App = New-Object -ComObject Illustrator.Application } catch {}
  }
  if (-not $script:App) {
    $result = @{
      quit = $false
      reason = "not attached"
      ownedProcesses = @(Get-AiOwnedProcesses).Count
      processes = @(Get-AiProcesses).Count
    }
    Clear-AiProcessOwnership
    return $result
  }
  $shouldQuit = $launchedByBridge -or $Force
  Restore-UIL
  if (-not $shouldQuit) {
    try { [System.Runtime.InteropServices.Marshal]::ReleaseComObject($script:App) | Out-Null } catch {}
    $script:App = $null
    Clear-AiProcessOwnership
    return @{ quit = $false; reason = "Illustrator was already running; left it open (pass force=true to quit)" }
  }

  Close-AllDocuments | Out-Null
  $quitError = $null
  try {
    $script:App.Quit()
  } catch {
    $quitError = $_.Exception.Message
    Write-Err "Quit() failed: $quitError"
  }
  Start-Sleep -Seconds 2

  $remainingOwned = @(Get-AiOwnedProcesses).Count
  for ($i = 0; $i -lt 15 -and $remainingOwned -gt 0; $i++) {
    Start-Sleep -Seconds 1
    $remainingOwned = @(Get-AiOwnedProcesses).Count
  }

  $forceStopped = 0
  if ($remainingOwned -gt 0) {
    $forceStopped = Stop-AiOwnedProcesses
    Start-Sleep -Seconds 1
    $remainingOwned = @(Get-AiOwnedProcesses).Count
  }

  try { [System.Runtime.InteropServices.Marshal]::ReleaseComObject($script:App) | Out-Null } catch {}
  $script:App = $null
  $remainingProcesses = @(Get-AiProcesses).Count
  $exited = ($remainingProcesses -eq 0)
  $result = @{
    quit = $exited
    exited = $exited
    forced = ($forceStopped -gt 0)
    forceStoppedOwned = $forceStopped
    remainingOwnedProcesses = $remainingOwned
    remainingProcesses = $remainingProcesses
    launchedByBridge = $launchedByBridge
  }
  if ($null -ne $quitError) { $result.quitError = $quitError }
  if (-not $exited) {
    if ($remainingOwned -gt 0) {
      $result.reason = "Illustrator is still running; $remainingOwned bridge-owned process(es) could not be stopped"
    } elseif (-not $launchedByBridge) {
      $result.reason = "Illustrator did not exit after Quit(); it was left running because this worker did not start it"
    } else {
      $result.reason = "Illustrator did not exit after Quit()"
    }
  }
  Clear-AiProcessOwnership
  return $result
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
        $ownedCount = @(Get-AiOwnedProcesses).Count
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
          running = ($count -gt 0); attached = $attached; processes = $count; ownedProcesses = $ownedCount;
          launchedByBridge = $script:Launched; pwsh = $PSVersionTable.PSVersion.ToString()
        } }
        return
      }
      'ensure' {
        Ensure-App
        Send-Json @{ id = $id; ok = $true; result = @{
          launched = $script:Launched; attached = $true;
          processes = @(Get-AiProcesses).Count;
          ownedProcesses = @(Get-AiOwnedProcesses).Count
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
        $force = Get-AiRequestBoolean $Req.params 'force' $false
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

if (-not $NoRun) {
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
}
