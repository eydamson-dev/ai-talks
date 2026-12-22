#!/usr/bin/env node
// Install AI Talks as a Claude Code plugin (works in the terminal and the VS Code extension).
// Removes the older standalone MCP server / Stop hook / /talk skill setup if present.
import {
  chmodSync,
  copyFileSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readlinkSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"

const PLUGIN_ROOT = path.dirname(fileURLToPath(import.meta.url))
const home = process.env.HOME ?? process.env.USERPROFILE ?? os.homedir()
const claudeDir = process.env.CLAUDE_CONFIG_DIR ?? path.join(home, ".claude")
const mcpConfigPath = process.env.AI_TALKS_CLAUDE_MCP_CONFIG ?? path.join(home, ".claude.json")
const settingsPath = path.join(claudeDir, "settings.json")
const skillsDir = path.join(claudeDir, "skills")
const pluginLink = path.join(skillsDir, "ai-talks")
const legacySkill = path.join(skillsDir, "talk")

function backup(file) {
  if (!existsSync(file)) return
  const target = `${file}.bak-ai-talks`
  if (!existsSync(target)) copyFileSync(file, target)
}

// A file that is there but cannot be read is never treated as empty: saving would erase it.
function readJson(file) {
  let text
  try {
    text = readFileSync(file, "utf8").replace(/^\uFEFF/, "")
  } catch (error) {
    if (error.code === "ENOENT") return {}
    throw error
  }
  if (!text.trim()) return {}
  try {
    return JSON.parse(text)
  } catch (error) {
    console.error(`error: ${file} is not valid JSON (${error.message}); fix it and run this again`)
    process.exit(1)
  }
}

function isSymlink(file) {
  try {
    return lstatSync(file).isSymbolicLink()
  } catch {
    return false
  }
}

// 1. Remove the older standalone setup (MCP channel server, Stop hook, /talk skill).
let mcpChanged = false
const mcpConfig = readJson(mcpConfigPath)
if (mcpConfig.mcpServers && typeof mcpConfig.mcpServers === "object") {
  const entry = mcpConfig.mcpServers["ai-talks"]
  if (entry && JSON.stringify(entry).includes("channel.mjs")) {
    delete mcpConfig.mcpServers["ai-talks"]
    mcpChanged = true
  }
}
if (mcpChanged) {
  backup(mcpConfigPath)
  writeFileSync(mcpConfigPath, `${JSON.stringify(mcpConfig, null, 2)}\n`)
}

const settings = readJson(settingsPath)
let settingsChanged = false
if (settings.hooks && Array.isArray(settings.hooks.Stop)) {
  const before = JSON.stringify(settings.hooks.Stop)
  settings.hooks.Stop = settings.hooks.Stop.map((group) => ({
    ...group,
    hooks: Array.isArray(group.hooks)
      ? group.hooks.filter((hook) => !(typeof hook?.command === "string" && hook.command.includes("hook-stop.mjs") && hook.command.includes("ai-talks")))
      : group.hooks,
  })).filter((group) => !Array.isArray(group.hooks) || group.hooks.length > 0)
  if (JSON.stringify(settings.hooks.Stop) !== before) settingsChanged = true
  if (settings.hooks.Stop.length === 0) {
    delete settings.hooks.Stop
    if (Object.keys(settings.hooks).length === 0) delete settings.hooks
  }
}
if (isSymlink(legacySkill)) {
  try {
    const target = readlinkSync(legacySkill)
    if (target.includes(path.join("ai-talks", "claude", "skills", "talk"))) rmSync(legacySkill, { force: true })
  } catch {}
}

// 2. Install the plugin as a personal skills-directory plugin (~/.claude/skills/ai-talks).
mkdirSync(skillsDir, { recursive: true })
if (existsSync(pluginLink) || isSymlink(pluginLink)) {
  if (isSymlink(pluginLink)) {
    rmSync(pluginLink, { force: true })
  } else {
    const existingManifest = readJson(path.join(pluginLink, ".claude-plugin", "plugin.json"))
    if (existingManifest.name === "ai-talks") rmSync(pluginLink, { recursive: true, force: true })
    else throw new Error(`${pluginLink} already exists and is not the AI Talks plugin`)
  }
}
cpSync(PLUGIN_ROOT, pluginLink, {
  recursive: true,
  filter: (src) => {
    const name = path.basename(src)
    return name !== "node_modules" && name !== "test"
  },
})
// The copy needs to know where the engine is (see findRepo in ipc.mjs).
writeFileSync(path.join(pluginLink, "install.json"), `${JSON.stringify({ home: path.dirname(PLUGIN_ROOT) }, null, 2)}\n`)

// 3. Enable the plugin in user settings.
if (!settings.enabledPlugins || typeof settings.enabledPlugins !== "object") settings.enabledPlugins = {}
if (settings.enabledPlugins["ai-talks@skills-dir"] !== true) {
  settings.enabledPlugins["ai-talks@skills-dir"] = true
  settingsChanged = true
}
if (settingsChanged) {
  backup(settingsPath)
  mkdirSync(path.dirname(settingsPath), { recursive: true })
  writeFileSync(settingsPath, `${JSON.stringify(settings, null, 2)}\n`)
}

// 4. Executable bits for scripts.
for (const file of ["bridge.mjs", "hook-stop.mjs", "hook-narrate.mjs", "hook-prompt.mjs", "control.mjs"]) {
  try {
    chmodSync(path.join(PLUGIN_ROOT, file), 0o755)
  } catch {}
}

console.log("AI Talks is installed as a Claude Code plugin.")
console.log(`  plugin:   ${pluginLink}`)
console.log(`  settings: ${settingsPath} (ai-talks@skills-dir enabled)`)
console.log("")
console.log("Restart Claude Code (terminal or the VS Code extension).")
console.log('A voice button appears above the prompt; run "/talk on" or click it.')
