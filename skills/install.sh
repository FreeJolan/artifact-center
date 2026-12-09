#!/bin/sh
# Installs the Artifact Center agent skill from __APP_URL__.
# Usage: curl -fsSL __APP_URL__/skill/install.sh | sh
# Run it again to upgrade. Set ARTIFACT_CENTER_SKILLS_DIR to install into another skills directory instead.
#
# The skill goes to ~/.agents/skills/artifact-center, which Codex, Cursor, Gemini CLI, GitHub Copilot and others read.
# Agents that only read their own directory get a symbolic link to it when they are installed on this machine.

SERVER="__APP_URL__"
NAME="artifact-center"

say() { printf '%s\n' "$*"; }
fail() {
  printf 'Error: %s\n' "$*" >&2
  exit 1
}

download() {
  if command -v curl >/dev/null 2>&1; then
    curl -fsSL --retry 2 --connect-timeout 10 -m 120 "$1" -o "$2"
  elif command -v wget >/dev/null 2>&1; then
    wget -q -T 120 -O "$2" "$1"
  else
    fail "curl or wget is needed to download the skill."
  fi
}

# The physical path of a directory, or nothing when it does not exist.
realdir() { (cd "$1" 2>/dev/null && pwd -P); }

# Directory|skills directory for agents that do not read ~/.agents/skills. A link is made only when the agent's
# directory exists, i.e. the agent is installed.
agent_table() {
  claude="${CLAUDE_CONFIG_DIR:-$HOME/.claude}"
  config="${XDG_CONFIG_HOME:-$HOME/.config}"
  cat <<EOF
Claude Code|$claude|$claude/skills
OpenCode|$config/opencode|$config/opencode/skills
Windsurf|$HOME/.codeium/windsurf|$HOME/.codeium/windsurf/skills
Antigravity|$HOME/.gemini/antigravity|$HOME/.gemini/config/skills
TRAE|$HOME/.trae|$HOME/.trae/skills
TRAE CN|$HOME/.trae-cn|$HOME/.trae-cn/skills
Qoder|$HOME/.qoder|$HOME/.qoder/skills
Kiro|$HOME/.kiro|$HOME/.kiro/skills
CodeBuddy|$HOME/.codebuddy|$HOME/.codebuddy/skills
Augment|$HOME/.augment|$HOME/.augment/skills
Continue|$HOME/.continue|$HOME/.continue/skills
Roo Code|$HOME/.roo|$HOME/.roo/skills
Kilo Code|$HOME/.kilocode|$HOME/.kilocode/skills
Qwen Code|$HOME/.qwen|$HOME/.qwen/skills
Junie|$HOME/.junie|$HOME/.junie/skills
Droid|$HOME/.factory|$HOME/.factory/skills
OpenHands|$HOME/.openhands|$HOME/.openhands/skills
Goose|$config/goose|$config/goose/skills
Crush|$config/crush|$config/crush/skills
EOF
}

link_into() {
  label=$1
  skills=$2
  link="$skills/$NAME"
  key=$(realdir "$skills")
  case "$seen" in *"|${key:-$skills}|"*) return 0 ;; esac
  seen="$seen|${key:-$skills}|"
  if [ "$(realdir "$link")" = "$(realdir "$dest")" ]; then
    say "  $label already reads it: $link"
    return 0
  fi
  if [ -L "$link" ] && [ ! -e "$link" ]; then
    rm -f "$link" 2>/dev/null || { link_failed; return 0; }
  elif [ -e "$link" ] || [ -L "$link" ]; then
    say "  Skipped $label: $link already exists; not overwriting it"
    return 0
  fi
  { mkdir -p "$skills" && ln -s "$dest" "$link"; } 2>/dev/null || { link_failed; return 0; }
  say "  Linked for $label: $link"
}

link_failed() {
  printf '  Could not link for %s: %s. Link it yourself: ln -s "%s" "%s"\n' "$label" "$link" "$dest" "$link" >&2
}

main() {
  command -v tar >/dev/null 2>&1 || fail "tar is needed to unpack the skill."
  tmp=$(mktemp -d 2>/dev/null || mktemp -d -t artifact-center) || fail "could not create a temporary directory."
  trap 'rm -rf "$tmp"' EXIT INT TERM

  say "Downloading the Artifact Center skill from $SERVER"
  download "$SERVER/skill/$NAME.tar.gz" "$tmp/skill.tar.gz" || fail "the download failed. Check that $SERVER is reachable."
  mkdir "$tmp/skill"
  tar -xzf "$tmp/skill.tar.gz" -C "$tmp/skill" || fail "the downloaded archive could not be unpacked."
  [ -f "$tmp/skill/SKILL.md" ] && [ -f "$tmp/skill/scripts/artifact-center.mjs" ] || fail "the downloaded archive is incomplete."

  if [ -n "$ARTIFACT_CENTER_SKILLS_DIR" ]; then
    base="$ARTIFACT_CENTER_SKILLS_DIR"
    link_agents=no
  else
    base="$HOME/.agents/skills"
    link_agents=yes
  fi
  dest="$base/$NAME"
  if [ -L "$dest" ]; then
    say "$dest is a symbolic link (perhaps to a local checkout); leaving it as it is."
  else
    mkdir -p "$base" || fail "could not create $base."
    if [ -e "$dest" ] && [ ! -f "$dest/SKILL.md" ]; then
      fail "$dest exists and does not look like this skill; move it away and run this again."
    fi
    rm -rf "$dest.new" && mv "$tmp/skill" "$dest.new" || fail "could not write to $base."
    rm -rf "$dest" && mv "$dest.new" "$dest" || fail "could not replace $dest."
    chmod 755 "$dest/scripts/artifact-center.mjs" 2>/dev/null
    say "Installed: $dest"
  fi

  if [ "$link_agents" = yes ]; then
    seen="|$(realdir "$base")|"
    agent_table >"$tmp/agents"
    while IFS='|' read -r label home dir; do
      if [ -d "$home" ]; then link_into "$label" "$dir"; fi
    done <"$tmp/agents"
  fi

  if command -v node >/dev/null 2>&1; then
    major=$(node -p 'process.versions.node.split(".")[0]' 2>/dev/null)
    if [ -n "$major" ] && [ "$major" -lt 18 ] 2>/dev/null; then
      say "Note: the skill needs Node.js 18 or later; this machine has $(node -v)."
    fi
  else
    say "Note: the skill needs Node.js 18 or later, which was not found on this machine."
  fi
  say ""
  say "Done. Restart your agent, then try: \"Make a Hello World HTML page and publish it to Artifact Center.\""
}

main "$@"
