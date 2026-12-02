$ErrorActionPreference = 'Stop'

function Assert-Equal {
  param(
    [object]$Actual,
    [object]$Expected,
    [string]$Message
  )
  if ($Actual -ne $Expected) {
    throw "$Message Expected: '$Expected'; actual: '$Actual'"
  }
}

function New-FakeAiProcess {
  param(
    [int]$Id,
    [datetime]$StartTime
  )
  [pscustomobject]@{
    Id = $Id
    StartTime = $StartTime
    MainWindowHandle = [IntPtr]::Zero
  }
}

$script:FakeProcesses = @{}
$script:StoppedProcessIds = [System.Collections.Generic.List[int]]::new()

function Get-Process {
  [CmdletBinding()]
  param(
    [string]$Name,
    [int]$Id
  )
  if ($PSBoundParameters.ContainsKey('Name')) {
    if ($Name -ne 'Illustrator') { return @() }
    return @($script:FakeProcesses.Values | Sort-Object Id)
  }
  if ($PSBoundParameters.ContainsKey('Id')) {
    return $script:FakeProcesses[[string]$Id]
  }
  return @($script:FakeProcesses.Values | Sort-Object Id)
}

function Stop-Process {
  [CmdletBinding()]
  param(
    [int]$Id,
    [switch]$Force
  )
  $key = [string]$Id
  if (-not $script:FakeProcesses.ContainsKey($key)) {
    throw "Cannot find a process with the identifier $Id"
  }
  $script:StoppedProcessIds.Add($Id)
  $script:FakeProcesses.Remove($key)
}

. (Join-Path $PSScriptRoot '..\src\worker.ps1') -NoRun

$startA = [datetime]::new(2026, 12, 1, 10, 0, 0, [DateTimeKind]::Utc)
$startB = $startA.AddSeconds(5)

$owned = New-FakeAiProcess -Id 4242 -StartTime $startA
$script:FakeProcesses['4242'] = $owned
Add-AiOwnedProcess $owned
Assert-Equal @(Get-AiOwnedProcesses).Count 1 'a matching PID and start time must remain bridge-owned'

$script:FakeProcesses['4242'] = New-FakeAiProcess -Id 4242 -StartTime $startB
Assert-Equal @(Get-AiOwnedProcesses).Count 0 'a reused PID with a different start time must be rejected'
Assert-Equal $script:OwnedProcesses.Count 0 'a reused PID must be removed from ownership state'

$owned = New-FakeAiProcess -Id 4243 -StartTime $startA
$script:FakeProcesses['4243'] = $owned
Add-AiOwnedProcess $owned
$script:FakeProcesses.Remove('4243')
Assert-Equal @(Get-AiOwnedProcesses).Count 0 'an exited process must not remain bridge-owned'
Assert-Equal $script:OwnedProcesses.Count 0 'an exited process must be removed from ownership state'

$owned = New-FakeAiProcess -Id 4244 -StartTime $startA
$script:FakeProcesses['4244'] = $owned
Add-AiOwnedProcess $owned
$script:FakeProcesses['4244'] = [pscustomobject]@{
  Id = 4244
  MainWindowHandle = [IntPtr]::Zero
}
Assert-Equal (Stop-AiOwnedProcesses) 0 'a process without a readable start time must never be force-stopped'
Assert-Equal $script:StoppedProcessIds.Count 0 'unreadable process identity must not reach Stop-Process'

$owned = New-FakeAiProcess -Id 4245 -StartTime $startA
$script:FakeProcesses['4245'] = $owned
Add-AiOwnedProcess $owned
Assert-Equal (Stop-AiOwnedProcesses) 1 'a matching bridge-owned process should be force-stopped'
Assert-Equal ($script:StoppedProcessIds -contains 4245) $true 'the matching process ID should be passed to Stop-Process'

Write-Host 'Worker ownership tests passed (5 scenarios).'
