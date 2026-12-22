# One-command installer and updater for AI Talks on Windows. Run it again to update.
#
#   powershell -NoProfile -ExecutionPolicy Bypass -Command "irm https://github.com/eydamson-dev/ai-talks/releases/latest/download/install.ps1 -UseBasicParsing | iex"
#
# It downloads the latest release (no git) into %LOCALAPPDATA%\ai-talks\app.
# From a git checkout, "install.ps1" uses that checkout instead.
#
# Environment overrides: AI_TALKS_HOME, AI_TALKS_ARCHIVE_URL (a .zip), OPENCODE_CONFIG.
$ErrorActionPreference = "Stop"
# Windows PowerShell downloads many times slower while it draws its progress bar.
$ProgressPreference = "SilentlyContinue"

$ArchiveUrl = if ($env:AI_TALKS_ARCHIVE_URL) { $env:AI_TALKS_ARCHIVE_URL } else { "https://github.com/eydamson-dev/ai-talks/releases/latest/download/ai-talks.zip" }
$LocalAppData = if ($env:LOCALAPPDATA) { $env:LOCALAPPDATA } else { Join-Path $HOME "AppData\Local" }
$Dest = if ($env:AI_TALKS_HOME) { $env:AI_TALKS_HOME } elseif ($env:VOICE_TALK_HOME) { $env:VOICE_TALK_HOME } else { Join-Path $LocalAppData "ai-talks\app" }
$ConfigPath = $env:OPENCODE_CONFIG
$Marker = ".ai-talks-install"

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

# Everything missing is found before anything is downloaded, and named with the command that adds it.
function Test-Requirements {
  $Winget = "winget install -e --source winget --id"
  $Missing = @()
  $Node = Get-Command node -ErrorAction SilentlyContinue
  if (-not $Node -or [int]((& node -v) -replace '^v(\d+).*', '$1') -lt 18) {
    $Missing += "Node.js 18 or newer:        $Winget OpenJS.NodeJS.LTS"
  }
  if (-not (Find-Python)) {
    $Missing += "Python 3.10 or newer:       $Winget Python.Python.3.13 --scope user"
  }
  $System = Join-Path $env:SystemRoot "System32"
  if (@("vcruntime140.dll", "vcruntime140_1.dll", "msvcp140.dll" | Where-Object { -not (Test-Path (Join-Path $System $_)) }).Count) {
    $Missing += "Microsoft Visual C++ runtime (asks for an administrator): $Winget Microsoft.VCRedist.2015+.x64"
  }
  if ($Missing.Count) {
    throw ("This computer is missing what AI Talks needs. Nothing was installed. Run:`n`n  " + ($Missing -join "`n  ") + "`n`nThen open a new PowerShell window and run the installer again.")
  }
}

# pnpm itself is not needed: npm can run it without installing anything.
function Invoke-Pnpm {
  if (Get-Command pnpm -ErrorAction SilentlyContinue) { & pnpm @args }
  else { & npm.cmd exec --yes --package=pnpm@10 "--" pnpm @args }
}

Test-Requirements

$Stage = $null
$ScriptDir = $PSScriptRoot
if ($ScriptDir -and (Test-Path (Join-Path $ScriptDir "engine\ai_talks\__main__.py")) -and -not (Test-Path (Join-Path $ScriptDir $Marker))) {
  $Root = $ScriptDir
  Write-Host "==> using the checkout in $Root"
} elseif (Test-Path (Join-Path $Dest ".git")) {
  $Root = $Dest
  Write-Host "==> using the git checkout in $Root (update it with git pull)"
} else {
  if ($ScriptDir -and (Test-Path (Join-Path $ScriptDir $Marker))) { $Dest = $ScriptDir }
  if ((Test-Path $Dest) -and -not (Test-Path (Join-Path $Dest $Marker)) -and (Get-ChildItem -Force $Dest | Select-Object -First 1)) {
    throw "$Dest exists and is not an AI Talks install; move it away or set AI_TALKS_HOME"
  }
  # Prepare the new version next to the old one, so a failed update leaves the old one working.
  $Stage = "$Dest.new"
  # A failed run leaves the old install as it was, and nothing half made beside it.
  trap { Remove-Item -Recurse -Force "$Dest.new" -ErrorAction SilentlyContinue; break }
  if (Test-Path $Stage) { Remove-Item -Recurse -Force $Stage }
  New-Item -ItemType Directory -Force -Path (Join-Path $Stage "src"), (Join-Path $Stage "app") | Out-Null
  Write-Host "==> downloading AI Talks"
  $Zip = Join-Path $Stage "src.zip"
  Invoke-WebRequest -Uri $ArchiveUrl -OutFile $Zip -UseBasicParsing
  Expand-Archive -Path $Zip -DestinationPath (Join-Path $Stage "src")
  $Source = (Get-ChildItem -Directory (Join-Path $Stage "src") | Select-Object -First 1).FullName
  if (-not $Source -or -not (Test-Path (Join-Path $Source "engine\ai_talks\__main__.py"))) { throw "the download does not contain AI Talks" }
  $Root = Join-Path $Stage "app"
  foreach ($Part in "engine", "opencode", "claude", "scripts", "install.ps1", "uninstall.ps1") {
    Move-Item (Join-Path $Source $Part) $Root
  }
  foreach ($Tests in "engine\tests", "opencode\test", "claude\test") {
    Remove-Item -Recurse -Force (Join-Path $Root $Tests) -ErrorAction SilentlyContinue
  }
  Set-Content -Path (Join-Path $Root $Marker) -Value "Created by install.ps1."
}

Write-Host "==> installing the AI Talks engine"
& powershell -NoProfile -ExecutionPolicy Bypass -File (Join-Path $Root "scripts\setup.ps1")
if ($LASTEXITCODE -ne 0) { throw "engine setup failed" }

Write-Host "==> installing the OpenCode plugin dependencies"
Push-Location (Join-Path $Root "opencode")
try {
  if ($Stage) { Invoke-Pnpm install --prod --frozen-lockfile } else { Invoke-Pnpm install }
} finally { Pop-Location }
if ($LASTEXITCODE -ne 0) { throw "pnpm install failed" }

if ($Stage) {
  if (Test-Path $Dest) {
    # Windows cannot move a folder that a running program uses.
    try { Move-Item $Dest (Join-Path $Stage "old") } catch {
      throw "AI Talks is in use. Close OpenCode and Claude Code, wait 15 seconds, and run the installer again."
    }
  }
  Move-Item $Root $Dest
  $Root = $Dest
  Remove-Item -Recurse -Force $Stage -ErrorAction SilentlyContinue
  Write-Host "==> installed AI Talks in $Root"
}

if (-not $ConfigPath) {
  $Candidates = @()
  if ($env:APPDATA) { $Candidates += (Join-Path $env:APPDATA "opencode\opencode.json") }
  if ($env:USERPROFILE) { $Candidates += (Join-Path $env:USERPROFILE ".config\opencode\opencode.json") }
  $ConfigPath = $Candidates | Where-Object { Test-Path $_ } | Select-Object -First 1
  if (-not $ConfigPath) {
    $BaseHome = if ($env:USERPROFILE) { $env:USERPROFILE } else { $HOME }
    $ConfigPath = Join-Path $BaseHome ".config\opencode\opencode.json"
  }
}
$ConfigPath = [Environment]::ExpandEnvironmentVariables($ConfigPath)
$PluginPath = (Resolve-Path (Join-Path $Root "opencode")).Path
New-Item -ItemType Directory -Force -Path (Split-Path -Parent $ConfigPath) | Out-Null

$Config = [ordered]@{}
if (Test-Path $ConfigPath) {
  $Raw = Get-Content -Raw -Encoding UTF8 -Path $ConfigPath
  if ($Raw -and $Raw.Trim()) {
    try {
      $Parsed = $Raw | ConvertFrom-Json
      foreach ($Property in $Parsed.PSObject.Properties) {
        $Config[$Property.Name] = $Property.Value
      }
    } catch {
      throw "error: $ConfigPath is not valid JSON ($($_.Exception.Message)); add `"$PluginPath`" to its plugins list by hand"
    }
  }
}

$Plugins = @()
if ($Config.Contains("plugins") -and $null -ne $Config["plugins"]) {
  $Plugins = @($Config["plugins"])
}
# Loading two copies would answer every /talk twice.
$Kept = @($Plugins | Where-Object { $_ -eq $PluginPath -or $_ -notmatch '[\\/]ai-talks([\\/]app)?[\\/]opencode$' })
if ($Kept -notcontains $PluginPath -or $Kept.Count -ne $Plugins.Count) {
  if ($Kept -notcontains $PluginPath) { $Kept += $PluginPath }
  $Plugins = $Kept
  $Config["plugins"] = @($Plugins)
  # Without a byte order mark: JSON readers reject one.
  [IO.File]::WriteAllText($ConfigPath, ($Config | ConvertTo-Json -Depth 20), (New-Object Text.UTF8Encoding $false))
  Write-Host "==> added $PluginPath to $ConfigPath"
} else {
  Write-Host "==> $PluginPath is already enabled in $ConfigPath"
}

$ClaudeDir = Join-Path $Root "claude"
if (Test-Path $ClaudeDir) {
  Write-Host "==> installing Claude Code support"
  # Claude Code's installer puts it here without adding the folder to PATH.
  if ((Get-Command claude -ErrorAction SilentlyContinue) -or (Test-Path (Join-Path $HOME ".local\bin\claude.exe"))) {
    & node (Join-Path $ClaudeDir "install-claude.mjs")
    if ($LASTEXITCODE -ne 0) { Write-Host "warning: Claude Code setup failed; run node `"$ClaudeDir\install-claude.mjs`" by hand" }
  } else {
    Write-Host "Claude Code is not on PATH; after installing it run: node `"$ClaudeDir\install-claude.mjs`""
  }
}

Write-Host "==> AI Talks is installed. Restart OpenCode or Claude Code, then type /talk in a session."
Write-Host "==> To update later, run the same install command again."
