# Uninstaller for AI Talks (Windows): reverses install.ps1. Run with -Help for the options.
#
#   powershell -NoProfile -ExecutionPolicy Bypass -Command "irm https://github.com/eydamson-dev/ai-talks/releases/latest/download/uninstall.ps1 -UseBasicParsing | iex"
#
# With options:
#   powershell -NoProfile -ExecutionPolicy Bypass -Command "& ([scriptblock]::Create((irm https://github.com/eydamson-dev/ai-talks/releases/latest/download/uninstall.ps1 -UseBasicParsing))) -DryRun"
param(
  [switch]$OpenCode,
  [switch]$Claude,
  [switch]$All,
  [switch]$PurgeData,
  [switch]$KeepData,
  [switch]$RemoveHex,
  [switch]$KeepHex,
  [switch]$DryRun,
  [switch]$Yes,
  [switch]$Help
)
$ErrorActionPreference = "Stop"

if ($Help) {
  Write-Host @"
Uninstaller for AI Talks (Windows), for OpenCode and Claude Code.

Options:
  -OpenCode    remove only the OpenCode plugin
  -Claude      remove only the Claude Code plugin
  -All         remove both (default)
  -PurgeData   delete engine data (venv, models, logs) without asking
  -KeepData    keep engine data without asking
  -RemoveHex   stop Hex and its start at sign-in without asking
  -KeepHex     leave Hex alone without asking
  -DryRun      show what would happen; change nothing and ask nothing
  -Yes         answer yes to every question that would be asked
  -Help        show this help

The program folder, the engine, its data and Hex are shared by both tools. While one
of them still has the plugin they are left alone, unless -PurgeData (data) or
-RemoveHex (Hex) is given.

Environment (same meaning as in install.ps1 and the engine):
  AI_TALKS_HOME, OPENCODE_CONFIG, CLAUDE_CONFIG_DIR, AI_TALKS_DATA_DIR,
  AI_TALKS_RUNTIME_DIR, AI_TALKS_PYTHON

Only a program folder made by install.ps1 is deleted, never a git checkout. A config
file is copied to "<file>.bak-ai-talks-uninstall-<time>" before it is edited.
"@
  return
}

function Log($Text) { Write-Host "==> $Text" }
function Note($Text) { Write-Host "    $Text" }
function First-Set { foreach ($Value in $args) { if ($Value) { return $Value } } }

$DoOpenCode = [bool]($OpenCode -or $All -or -not $Claude)
$DoClaude = [bool]($Claude -or $All -or -not $OpenCode)

$UserHome = First-Set $env:USERPROFILE $HOME
$LocalAppData = First-Set $env:LOCALAPPDATA (Join-Path $UserHome "AppData\Local")
$DataDir = First-Set $env:AI_TALKS_DATA_DIR $env:VOICE_TALK_DATA_DIR (Join-Path $LocalAppData "ai-talks")
$Root = First-Set $env:AI_TALKS_HOME $env:VOICE_TALK_HOME $PSScriptRoot (Join-Path $LocalAppData "ai-talks\app")
$ClaudeDir = First-Set $env:CLAUDE_CONFIG_DIR (Join-Path $UserHome ".claude")
$ClaudeMcpConfig = First-Set $env:AI_TALKS_CLAUDE_MCP_CONFIG (Join-Path $UserHome ".claude.json")
$RuntimeDir = First-Set $env:AI_TALKS_RUNTIME_DIR $env:VOICE_TALK_RUNTIME_DIR (Join-Path $DataDir "run")
$EnginePython = First-Set $env:AI_TALKS_PYTHON $env:VOICE_TALK_PYTHON (Join-Path $DataDir "venv\Scripts\python.exe")
if ($env:OPENCODE_CONFIG) {
  $OpenCodeConfigs = @($env:OPENCODE_CONFIG)
} else {
  $OpenCodeConfigs = @((Join-Path $UserHome ".config\opencode\opencode.json"))
  if ($env:APPDATA) { $OpenCodeConfigs += (Join-Path $env:APPDATA "opencode\opencode.json") }
}

# Ask a yes/no question. Without somebody to answer the answer is no.
function Confirm-Step($Question) {
  if ($Yes) { return $true }
  if ($DryRun) { Note "would ask: $Question"; return $false }
  try {
    if (-not [Environment]::UserInteractive -or [Console]::IsInputRedirected) { throw "no terminal" }
    return (Read-Host "$Question [y/N]") -match '^\s*y(es)?\s*$'
  } catch {
    Note "no terminal to ask on, assuming no: $Question"
    return $false
  }
}

# rmdir, unlike Remove-Item in Windows PowerShell, never follows the links that pnpm makes.
# Returns false, and says so, when something is still there.
function Remove-Tree($Path) {
  if ($DryRun) { Note "would delete $Path"; return $true }
  for ($Attempt = 0; $Attempt -lt 10 -and (Test-Path -LiteralPath $Path); $Attempt++) {
    if ($Attempt) { Start-Sleep -Milliseconds 500 }
    $ErrorActionPreference = "Continue"
    if (Test-Path -LiteralPath $Path -PathType Container) { & cmd.exe /d /c "rmdir /s /q `"$Path`"" 2>$null }
    else { Remove-Item -LiteralPath $Path -Force -ErrorAction SilentlyContinue }
  }
  if (Test-Path -LiteralPath $Path) {
    Note "could not delete all of $Path; something is still using it"
    $State.Failed = $true
    return $false
  }
  return $true
}

$State = @{ Failed = $false }
if ($DryRun) { Log "dry run: nothing will be changed" }
if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
  throw "Node.js is needed to edit the settings files: winget install -e --source winget --id OpenJS.NodeJS.LTS"
}

# -- 1. Unregister the plugins ---------------------------------------------------
# Done before the engine is stopped. Prints the tools that still have the plugin.
Log "removing the plugin"
$Unregister = @'
const fs = require("fs")
const path = require("path")
const [doOpenCode, doClaude, dry, pluginPath, claudeDir, mcpPath] = process.argv.slice(2, 8).map((a, i) => (i < 3 ? a === "1" : a))
const openCodePaths = process.argv.slice(8)
const settingsPath = path.join(claudeDir, "settings.json")
const stamp = new Date().toISOString().replace(/[-:T]/g, "").slice(0, 14)
const verb = dry ? "would remove" : "removed"
let failed = false
const say = (text) => console.error(`    ${text}`)
const object = (v) => v && typeof v === "object" && !Array.isArray(v)

// The JSON object in file, {} when there is none, or null when it is unreadable.
function load(file) {
  try {
    const text = fs.readFileSync(file, "utf8").replace(/^\uFEFF/, "")
    const data = text.trim() ? JSON.parse(text) : {}
    if (!object(data)) throw new Error("not a JSON object")
    return data
  } catch (error) {
    if (error.code === "ENOENT") return {}
    say(`error: cannot read ${file}: ${error.message}`)
    return null
  }
}
function save(file, data) {
  if (dry) return
  fs.copyFileSync(file, `${file}.bak-ai-talks-uninstall-${stamp}`)
  fs.writeFileSync(file, JSON.stringify(data, null, 2) + "\n")
}
const norm = (p) => path.resolve(p).toLowerCase()
const ourEntry = (entry) =>
  typeof entry === "string" && path.isAbsolute(entry) &&
  (norm(entry) === norm(pluginPath) || /[\\/]ai-talks([\\/]app)?[\\/]opencode$/.test(norm(entry)))

let openCodeLeft = false
let openCodeFound = false
for (const file of openCodePaths) {
  const data = load(file)
  if (data === null) {
    openCodeLeft = true
    if (doOpenCode) failed = true
    continue
  }
  const ours = Array.isArray(data.plugins) ? data.plugins.filter(ourEntry) : []
  if (!ours.length) continue
  openCodeFound = true
  if (!doOpenCode) {
    openCodeLeft = true
    continue
  }
  data.plugins = data.plugins.filter((p) => !ours.includes(p))
  save(file, data)
  for (const entry of ours) say(`OpenCode: ${verb} ${entry} from ${file}`)
}
if (doOpenCode && !openCodeFound) say("OpenCode: not enabled")

const plugin = path.join(claudeDir, "skills", "ai-talks")
const lstat = (p) => { try { return fs.lstatSync(p) } catch { return null } }
const isLink = !!lstat(plugin)?.isSymbolicLink()
let pluginOurs = isLink
if (!isLink && fs.existsSync(plugin)) pluginOurs = load(path.join(plugin, ".claude-plugin", "plugin.json"))?.name === "ai-talks"
let claudeLeft = pluginOurs
if (doClaude) {
  let found = false
  const settings = load(settingsPath)
  const mcp = load(mcpPath)
  failed = failed || settings === null || mcp === null
  if (settings) {
    const removed = []
    if (object(settings.enabledPlugins) && "ai-talks@skills-dir" in settings.enabledPlugins) {
      delete settings.enabledPlugins["ai-talks@skills-dir"]
      if (!Object.keys(settings.enabledPlugins).length) delete settings.enabledPlugins
      removed.push("ai-talks@skills-dir")
    }
    const stop = settings.hooks?.Stop
    if (Array.isArray(stop)) {
      const oldHook = (h) => String(h?.command ?? "").includes("hook-stop.mjs") && String(h?.command ?? "").includes("ai-talks")
      const groups = []
      let changed = false
      for (let group of stop) {
        if (Array.isArray(group?.hooks) && group.hooks.some(oldHook)) {
          changed = true
          const inner = group.hooks.filter((h) => !oldHook(h))
          if (!inner.length) continue
          group = { ...group, hooks: inner }
        }
        groups.push(group)
      }
      if (changed) {
        if (groups.length) settings.hooks.Stop = groups
        else {
          delete settings.hooks.Stop
          if (!Object.keys(settings.hooks).length) delete settings.hooks
        }
        removed.push("the old Stop hook")
      }
    }
    if (removed.length) {
      found = true
      save(settingsPath, settings)
      say(`Claude Code: ${verb} ${removed.join(" and ")} from ${settingsPath}`)
    }
  }
  if (JSON.stringify(mcp?.mcpServers?.["ai-talks"] ?? "").includes("channel.mjs")) {
    found = true
    delete mcp.mcpServers["ai-talks"]
    save(mcpPath, mcp)
    say(`Claude Code: ${verb} the old MCP server from ${mcpPath}`)
  }
  const legacy = path.join(claudeDir, "skills", "talk")
  if (lstat(legacy)?.isSymbolicLink() && fs.readlinkSync(legacy).replace(/\\/g, "/").includes("ai-talks/claude/skills/talk")) {
    found = true
    if (!dry) fs.rmSync(legacy, { force: true })
    say(`Claude Code: ${verb} ${legacy}`)
  }
  if (pluginOurs) {
    found = true
    // A link is removed by itself; what it points to is left alone.
    if (!dry) isLink ? fs.rmSync(plugin, { force: true }) : fs.rmSync(plugin, { recursive: true, force: true })
    say(`Claude Code: ${verb} ${plugin}`)
    claudeLeft = false
  } else if (fs.existsSync(plugin)) say(`Claude Code: ${plugin} is not the AI Talks plugin; left in place`)
  if (!found) say("Claude Code: not installed")
}
console.log([openCodeLeft && "OpenCode", claudeLeft && "Claude Code"].filter(Boolean).join(" and "))
process.exit(failed ? 3 : 0)
'@
$Helper = Join-Path ([IO.Path]::GetTempPath()) "ai-talks-uninstall-$PID.cjs"
[IO.File]::WriteAllText($Helper, $Unregister)
try {
  $Flags = @($DoOpenCode, $DoClaude, [bool]$DryRun) | ForEach-Object { if ($_) { "1" } else { "0" } }
  $Remaining = "$(& node $Helper @Flags (Join-Path $Root 'opencode') $ClaudeDir $ClaudeMcpConfig @OpenCodeConfigs)".Trim()
  $Status = $LASTEXITCODE
} finally {
  Remove-Item -LiteralPath $Helper -Force -ErrorAction SilentlyContinue
}
if ($Status -ne 0 -and $Status -ne 3) { throw "could not remove the plugin" }

# -- 2. Decide what happens to the shared parts ----------------------------------
# With the plugin still in use (or a config we could not read), only explicit flags count.
$SharedFree = (-not $Remaining) -and $Status -eq 0

$RemoveData = $false
if (Test-Path $DataDir) {
  if ($PurgeData) { $RemoveData = $true }
  elseif (-not $KeepData -and $SharedFree) {
    $Bytes = (Get-ChildItem -LiteralPath $DataDir -Recurse -File -Force -ErrorAction SilentlyContinue | Measure-Object Length -Sum).Sum
    $RemoveData = Confirm-Step ("Delete the engine data in $DataDir ({0:N0} MB: Python venv, voice models, logs)?" -f ($Bytes / 1MB))
  }
}

$HexDir = if ($env:APPDATA) { Join-Path $env:APPDATA "hex" } else { $null }
$HexExe = if ($HexDir) { Join-Path $HexDir "bin\hex.com" } else { $null }
$RunKey = "HKCU:\Software\Microsoft\Windows\CurrentVersion\Run"
$StopHex = $false
if ($HexExe -and (Test-Path $HexExe)) {
  if ($RemoveHex) { $StopHex = $true }
  elseif (-not $KeepHex -and $SharedFree) {
    $StopHex = Confirm-Step "Stop Hex speech recognition and its start at sign-in? Other apps may use it."
  }
} elseif ($RemoveHex) {
  Note "Hex is not installed"
}

# -- 3. Stop the engine ----------------------------------------------------------
# Match the whole command line, so an editor or shell that only mentions it is safe.
function Get-VoiceProcesses {
  $All = @(Get-CimInstance Win32_Process)
  $Bridge = (Join-Path $ClaudeDir "skills\ai-talks\bridge.mjs")
  # The venv's python.exe starts the real interpreter as a child with the same arguments.
  $Engine = @($All | Where-Object { $_.CommandLine -match '\s-m\s+(ai_talks|voice_talk)\s*$' -and
      ($_.ExecutablePath -eq $EnginePython -or $_.CommandLine.Contains($EnginePython)) })
  $Engine += @($All | Where-Object { $Engine.ProcessId -contains $_.ParentProcessId -and $_.CommandLine -match '\s-m\s+(ai_talks|voice_talk)\s*$' })
  # The Claude Code listener would start the engine again, so it goes first.
  $Listeners = @($All | Where-Object { $_.Name -eq "node.exe" -and $_.CommandLine -and $_.CommandLine.Replace("/", "\").Contains($Bridge) })
  @($Listeners) + @($Engine) | Sort-Object ProcessId -Unique
}

if ($SharedFree -or $RemoveData) {
  Log "stopping the engine"
  $Processes = @(Get-VoiceProcesses | Sort-Object { $_.Name -ne "node.exe" })
  if (-not $Processes.Count) {
    Note "the engine is not running"
  } elseif ($DryRun) {
    Note "would stop the engine (pid $($Processes.ProcessId -join ' '))"
  } else {
    foreach ($Process in $Processes) { Stop-Process -Id $Process.ProcessId -Force -ErrorAction SilentlyContinue }
    Wait-Process -Id $Processes.ProcessId -Timeout 10 -ErrorAction SilentlyContinue
    Note "stopped the engine"
  }
  if (-not $DryRun) {
    Remove-Item (Join-Path $RuntimeDir "engine.json"), (Join-Path $RuntimeDir "tmp\tts-*.wav") -Force -ErrorAction SilentlyContinue
  }
} else {
  $Who = if ($Remaining) { $Remaining } else { "a config file that could not be read" }
  Log "leaving the engine alone: $Who may still use it"
}

# Before the folders are deleted: a Hex started by the engine may be standing in one.
if ($StopHex) {
  Log "stopping Hex (the program and its models stay installed)"
  if ($DryRun) {
    Note "would quit Hex and remove its start at sign-in"
  } else {
    $ErrorActionPreference = "Continue"
    & $HexExe quit 2>$null | Out-Null
    Remove-ItemProperty -Path $RunKey -Name "Hex" -ErrorAction SilentlyContinue
    $ErrorActionPreference = "Stop"
  }
  Note "to remove Hex itself: irm https://anoma.ly/hex/files/install-windows.ps1 -OutFile hex.ps1; powershell -ExecutionPolicy Bypass -File hex.ps1 -Uninstall"
}

# A shell standing inside a folder keeps Windows from deleting it.
if ((Get-Location).Path.StartsWith($DataDir, "OrdinalIgnoreCase")) { Set-Location $UserHome }

# -- 4. Program folder ------------------------------------------------------------
function Test-Installed($Folder) {
  (Test-Path (Join-Path $Folder ".ai-talks-install")) -and -not (Test-Path (Join-Path $Folder ".git"))
}
$RootKept = Test-Path $Root
if ($SharedFree) {
  $Folders = @($Root, (Join-Path $DataDir "app")) | Select-Object -Unique
  foreach ($Folder in $Folders) {
    if ((Test-Path $Folder) -and (Test-Installed $Folder)) {
      Log "deleting the program folder $Folder"
      if ((Remove-Tree $Folder) -and $Folder -eq $Root) { $RootKept = $false }
    }
    # Left by an install that was cut off.
    if (Test-Path "$Folder.new") { $null = Remove-Tree "$Folder.new" }
  }
}

# -- 5. Engine data --------------------------------------------------------------
if ($RemoveData) {
  Log "deleting the engine data in $DataDir"
  if (Test-Path (Join-Path $DataDir "hex-vocabulary.json")) {
    Note "words that voice mode added to Hex stay there; see: hex vocabulary list"
  }
  # Only what AI Talks creates, in case AI_TALKS_DATA_DIR is a shared folder.
  foreach ($Name in "venv", "models", "logs", "run", "claude-sessions", "claude-spoken", "claude-voice.json", "hex-vocabulary.json") {
    $Path = Join-Path $DataDir $Name
    if (Test-Path $Path) { $null = Remove-Tree $Path }
  }
  if (-not $DryRun -and (Test-Path $DataDir) -and -not (Test-Path (Join-Path $DataDir "app"))) {
    if (Get-ChildItem -LiteralPath $DataDir -Force) { Note "$DataDir still holds other files; left in place" }
    else { $null = Remove-Tree $DataDir }
  }
} elseif (Test-Path $DataDir) {
  Log "keeping the engine data in $DataDir"
}

# -- Summary ---------------------------------------------------------------------
if ($Status -ne 0 -or $State.Failed) {
  throw "not everything was removed. Fix what is named above (close OpenCode and Claude Code if files are in use) and run this again."
}
if ($DryRun) {
  Log "dry run finished; nothing was changed"
} else {
  Log "done. Restart the tools you removed AI Talks from."
  if ($RootKept) { Note "The folder $Root was not deleted." }
  if ($DoOpenCode) { Note "If your OpenCode config is rendered from dotfiles, remove the plugin path there too." }
}
