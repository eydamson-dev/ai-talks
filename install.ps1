# One-command installer for AI Talks on Windows.
#
#   powershell -NoProfile -ExecutionPolicy Bypass -Command "irm https://raw.githubusercontent.com/eydamson-dev/ai-talks/main/install.ps1 | iex"
#
# Environment overrides: AI_TALKS_HOME, AI_TALKS_REPO_URL, OPENCODE_CONFIG.
$ErrorActionPreference = "Stop"

$RepoUrl = if ($env:AI_TALKS_REPO_URL) { $env:AI_TALKS_REPO_URL } else { "https://github.com/eydamson-dev/ai-talks.git" }
$Dest = if ($env:AI_TALKS_HOME) { $env:AI_TALKS_HOME } else { Join-Path $HOME "projects\ai-talks" }
$ConfigPath = $env:OPENCODE_CONFIG

function Require-Command($Name) {
  if (-not (Get-Command $Name -ErrorAction SilentlyContinue)) {
    throw "Missing required command: $Name. Install it and run the installer again."
  }
}

if (Test-Path (Join-Path $Dest "engine\voice_talk\__main__.py")) {
  $Root = $Dest
} else {
  Require-Command git
  Write-Host "==> cloning AI Talks into $Dest"
  New-Item -ItemType Directory -Force -Path (Split-Path -Parent $Dest) | Out-Null
  git clone $RepoUrl $Dest
  if ($LASTEXITCODE -ne 0) { throw "git clone failed" }
  $Root = $Dest
}

Require-Command node
Require-Command pnpm

Write-Host "==> installing the AI Talks engine"
& powershell -NoProfile -ExecutionPolicy Bypass -File (Join-Path $Root "scripts\setup.ps1")
if ($LASTEXITCODE -ne 0) { throw "engine setup failed" }

Write-Host "==> installing the OpenCode plugin dependencies"
Push-Location (Join-Path $Root "opencode")
try { pnpm install } finally { Pop-Location }
if ($LASTEXITCODE -ne 0) { throw "pnpm install failed" }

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
  $Raw = Get-Content -Raw -Path $ConfigPath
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
if ($Plugins -notcontains $PluginPath) {
  $Plugins += $PluginPath
  $Config["plugins"] = @($Plugins)
  ($Config | ConvertTo-Json -Depth 20) | Set-Content -Encoding UTF8 -Path $ConfigPath
  Write-Host "==> added $PluginPath to $ConfigPath"
} else {
  Write-Host "==> $PluginPath is already enabled in $ConfigPath"
}

$ClaudeDir = Join-Path $Root "claude"
if (Test-Path $ClaudeDir) {
  Write-Host "==> installing Claude Code support"
  if (Get-Command claude -ErrorAction SilentlyContinue) {
    & node (Join-Path $ClaudeDir "install-claude.mjs")
  } else {
    Write-Host "Claude Code is not on PATH; after installing it run: node `"$ClaudeDir\install-claude.mjs`""
  }
}

Write-Host "==> AI Talks is installed. Restart OpenCode, then type /talk in a session."
Write-Host "For Claude Code: claude --dangerously-load-development-channels server:ai-talks, then /talk on"
