# Set up the AI Talks engine on Windows: Python venv and model files in
# %LOCALAPPDATA%\ai-talks (or AI_TALKS_DATA_DIR), and the optional Hex speech
# recognizer (set AI_TALKS_SKIP_HEX=1 to skip Hex and use faster-whisper).
$ErrorActionPreference = "Stop"
$ProgressPreference = "SilentlyContinue"

# The first real Python 3.10 or newer. Windows ships a "python" that only opens the Store, and a
# Python installed a moment ago is not on this window's PATH yet, so each candidate is run.
function Find-Python {
  $Candidates = @()
  foreach ($Name in "python", "py") {
    $Command = Get-Command $Name -ErrorAction SilentlyContinue
    if ($Command) { $Candidates += $Command.Source }
  }
  if ($env:LOCALAPPDATA) {
    $Candidates += @(Get-ChildItem (Join-Path $env:LOCALAPPDATA "Programs\Python\Python3*\python.exe") -ErrorAction SilentlyContinue |
      Sort-Object { [int]($_.Directory.Name -replace '\D', '') } -Descending | ForEach-Object { $_.FullName })
  }
  $Probe = "import sys, venv, ensurepip; print(sys.executable) if sys.version_info >= (3, 10) else None"
  foreach ($Candidate in $Candidates) {
    $ErrorActionPreference = "Continue"
    $Found = & $Candidate -c $Probe 2>$null
    if ($LASTEXITCODE -eq 0 -and $Found) { return "$Found".Trim() }
  }
  return $null
}

$Root = Split-Path -Parent $PSScriptRoot
$DataDir = if ($env:AI_TALKS_DATA_DIR) {
  $env:AI_TALKS_DATA_DIR
} elseif ($env:VOICE_TALK_DATA_DIR) {
  $env:VOICE_TALK_DATA_DIR
} elseif ($env:LOCALAPPDATA) {
  Join-Path $env:LOCALAPPDATA "ai-talks"
} else {
  Join-Path $HOME "AppData\Local\ai-talks"
}
$Venv = Join-Path $DataDir "venv"
$Models = Join-Path $DataDir "models"
$VenvPython = Join-Path $Venv "Scripts\python.exe"
New-Item -ItemType Directory -Force -Path $Models, (Join-Path $DataDir "logs"), (Join-Path $DataDir "run") | Out-Null

# A venv that has no pip was left by a run that failed halfway; make it again.
function Test-Venv {
  if (-not (Test-Path $VenvPython)) { return $false }
  $ErrorActionPreference = "Continue"
  & $VenvPython -m pip --version 2>$null | Out-Null
  return $LASTEXITCODE -eq 0
}
if (-not (Test-Venv)) {
  $Python = Find-Python
  if (-not $Python) { throw "Python 3.10 or newer is required: winget install -e --source winget --id Python.Python.3.13 --scope user" }
  Write-Host "==> creating venv at $Venv"
  & $Python -m venv --clear $Venv
  if ($LASTEXITCODE -ne 0) { throw "could not create the Python venv" }
}

Write-Host "==> installing Python requirements"
& $VenvPython -m pip install --quiet --upgrade pip | Out-Null
& $VenvPython -m pip install --quiet -r (Join-Path $Root "engine\requirements.txt")
if ($LASTEXITCODE -ne 0) { throw "pip install failed" }

function Get-ModelFile([string]$Name, [string]$Url) {
  $Path = Join-Path $Models $Name
  if (Test-Path $Path) { return }
  Write-Host "==> downloading $Name ..."
  Invoke-WebRequest -Uri $Url -OutFile "$Path.tmp" -UseBasicParsing
  Move-Item -Force "$Path.tmp" $Path
}

$KokoroUrl = "https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files-v1.0"
Get-ModelFile "kokoro-v1.0.onnx" "$KokoroUrl/kokoro-v1.0.onnx"
Get-ModelFile "voices-v1.0.bin" "$KokoroUrl/voices-v1.0.bin"
Get-ModelFile "silero_vad.onnx" "https://raw.githubusercontent.com/snakers4/silero-vad/v6.3/src/silero_vad/data/silero_vad.onnx"

$SileroSha = "f6f4407b41e05e277e7f5cfd9b9ae957b1dfe763c6076a934734c0b448e09b31"
$SileroPath = Join-Path $Models "silero_vad.onnx"
if (Test-Path $SileroPath) {
  $Actual = (Get-FileHash -Algorithm SHA256 $SileroPath).Hash.ToLower()
  if ($Actual -ne $SileroSha) {
    Write-Host "warning: silero_vad.onnx checksum mismatch; removing it"
    Remove-Item -Force $SileroPath
  }
}

# Hex is the preferred speech recognizer (local Parakeet); faster-whisper is the fallback.
function Resolve-Hex {
  $Cmd = Get-Command hex -ErrorAction SilentlyContinue
  if ($Cmd) { return $Cmd.Source }
  $Candidate = Join-Path $env:APPDATA "hex\bin\hex.com"
  if (Test-Path $Candidate) { return $Candidate }
  return $null
}

$SkipHex = if ($env:AI_TALKS_SKIP_HEX) { $env:AI_TALKS_SKIP_HEX } else { $env:VOICE_TALK_SKIP_HEX }
if ($SkipHex -eq "1") {
  Write-Host "skipping Hex (AI_TALKS_SKIP_HEX=1); voice mode uses faster-whisper"
} else {
  $Hex = Resolve-Hex
  if (-not $Hex) {
    Write-Host "==> installing Hex (local speech recognition)"
    $HexInstaller = Join-Path $env:TEMP "hex-install-windows.ps1"
    try {
      Invoke-WebRequest -Uri "https://anoma.ly/hex/files/install-windows.ps1" -OutFile $HexInstaller -UseBasicParsing
      # Hex's installer runs in its own PowerShell, which would draw the slow progress bar again.
      & powershell -NoProfile -ExecutionPolicy Bypass -Command "`$ProgressPreference='SilentlyContinue'; & '$($HexInstaller -replace "'", "''")'"
    } catch {
      Write-Host "warning: Hex install failed; voice mode will use faster-whisper instead"
    }
    if (Test-Path (Join-Path $env:APPDATA "hex\bin")) {
      $env:PATH = (Join-Path $env:APPDATA "hex\bin") + ";" + $env:PATH
    }
    $Hex = Resolve-Hex
  }
  if (-not $Hex) {
    Write-Host "warning: Hex is not available; voice mode will use faster-whisper instead"
  } else {
    Write-Host "==> ensuring Hex model Parakeet Unified English (731 MB if not cached)"
    try {
      & $Hex model install parakeet_unified_en --json | Out-Null
    } catch {
      Write-Host "warning: Hex model setup failed; voice mode falls back to faster-whisper if Hex cannot load it"
    }
    $Biased = $false
    for ($Attempt = 0; $Attempt -lt 5; $Attempt++) {
      try {
        & $Hex labs on vocabulary-biasing | Out-Null
        if ($LASTEXITCODE -eq 0) { $Biased = $true; break }
      } catch {}
      Start-Sleep -Seconds 1
    }
    if (-not $Biased) {
      Write-Host "warning: could not turn on Hex vocabulary biasing; project terms may be misheard"
    }
    try {
      # Start Hex in the background (tray app); its local API comes up once first-run setup is done.
      Start-Process -FilePath $Hex -ArgumentList "app", "--hidden" -WindowStyle Hidden -ErrorAction SilentlyContinue
    } catch {}
    Write-Host "Hex ready (vocabulary biasing on; keep Hex running for Hex dictation, otherwise AI Talks uses faster-whisper)"
  }
}

Write-Host "==> checking that the engine can speak"
$env:PYTHONPATH = Join-Path $Root "engine"
& $VenvPython -m ai_talks.check
if ($LASTEXITCODE -ne 0) { throw "the voice engine does not work yet; see the message above" }
Remove-Item Env:PYTHONPATH

Write-Host "engine ready at $DataDir"
if ($SkipHex -eq "1") {
  Write-Host "voice mode uses faster-whisper; its model downloads on first use"
} else {
  Write-Host "voice mode uses Hex when its service is running; faster-whisper downloads its model on first fallback use"
}
