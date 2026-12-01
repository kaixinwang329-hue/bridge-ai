param(
  [Parameter(Mandatory = $true)][string]$Path,
  [string]$Language = 'zh-CN',
  [int]$MaxAlternatives = 5
)
$ErrorActionPreference = 'Stop'
try { [Console]::OutputEncoding = [System.Text.Encoding]::UTF8 } catch { }
$OutputEncoding = [System.Text.Encoding]::UTF8
Add-Type -AssemblyName System.Speech

function Write-Result($obj) {
  $obj | ConvertTo-Json -Compress -Depth 6
}

try {
  if (-not (Test-Path -LiteralPath $Path -PathType Leaf)) {
    Write-Result @{ ok = $false; error = "audio file not found: $Path" }
    exit 0
  }
  $full = (Resolve-Path -LiteralPath $Path).Path
  $culture = [System.Globalization.CultureInfo]::GetCultureInfo($Language)
  $recognizers = [System.Speech.Recognition.SpeechRecognitionEngine]::InstalledRecognizers()
  $info = $recognizers | Where-Object { $_.Culture.Name -eq $culture.Name } | Select-Object -First 1
  if (-not $info) {
    $available = ($recognizers | ForEach-Object { $_.Culture.Name }) -join ','
    Write-Result @{ ok = $false; error = "no Windows speech recognizer for $Language (available: $available)" }
    exit 0
  }

  $engine = [System.Speech.Recognition.SpeechRecognitionEngine]::new($info)
  try {
    $engine.InitialSilenceTimeout = [TimeSpan]::FromSeconds(4)
    $engine.BabbleTimeout = [TimeSpan]::FromSeconds(3)
    $engine.EndSilenceTimeout = [TimeSpan]::FromSeconds(1)
    $engine.EndSilenceTimeoutAmbiguous = [TimeSpan]::FromSeconds(1)
    $engine.LoadGrammar([System.Speech.Recognition.DictationGrammar]::new())
    $engine.SetInputToWaveFile($full)
    $result = $engine.Recognize()
    if ($null -eq $result) {
      Write-Result @{ ok = $false; error = 'no speech recognized'; provider = 'windows'; recognizer = $info.Name; culture = $info.Culture.Name }
      exit 0
    }
    $alternatives = @()
    foreach ($alt in $result.Alternates) {
      $alternatives += @{ text = [string]$alt.Text; confidence = [double]$alt.Confidence }
    }
    Write-Result @{
      ok = $true
      text = [string]$result.Text
      confidence = [double]$result.Confidence
      alternatives = $alternatives
      provider = 'windows'
      recognizer = $info.Name
      culture = $info.Culture.Name
    }
  } finally {
    $engine.Dispose()
  }
} catch {
  Write-Result @{ ok = $false; error = $_.Exception.Message; provider = 'windows'; culture = $Language }
}
