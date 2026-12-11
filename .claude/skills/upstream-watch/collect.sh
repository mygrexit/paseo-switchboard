#!/bin/sh
# Collects what changed in Paseo since the last checked release, for the upstream-watch skill.
# Usage: sh collect.sh               (scheduled: from the last checked release in state.json)
#        sh collect.sh --from-baseline   (by hand before an update: from the version in package.json)
# Reads only; runs nothing from the Paseo sources it fetches. Writes to tmp/upstream-watch/ of the main
# checkout (git-ignored): the bare clone, and run/ with this run's diffs and release data. It never
# writes state.json; the skill does that once the run is done.
#
# Network: github.com, api.github.com (unauthenticated) and registry.npmjs.org, directly, not through
# the Agent Vault proxy (its GitHub service does not allow repositories outside mygrexit).
set -eu
# Any failure ends with one line the skill turns into "Check not possible".
trap 'rc=$?; [ "$rc" -eq 0 ] || echo "PASEO ERROR (exit $rc)"' EXIT

main=$(dirname "$(git rev-parse --path-format=absolute --git-common-dir)")
work="$main/tmp/upstream-watch"
repo="$work/paseo.git"
run="$work/run"
mkdir -p "$work"
rm -rf "$run"
mkdir -p "$run"

baseline=$(node -p "require(process.argv[1]).devDependencies['@getpaseo/plugin']" "$main/package.json")
last=""
mode=scheduled
[ "${1:-}" = "--from-baseline" ] && mode=manual
if [ "$mode" = scheduled ] && [ -f "$work/state.json" ]; then
  last=$(node -p "JSON.parse(require('fs').readFileSync(process.argv[1], 'utf8')).paseo || ''" "$work/state.json")
fi
from=${last:-v$baseline}

if [ ! -d "$repo" ]; then
  git clone --quiet --bare --filter=blob:none https://github.com/getpaseo/paseo.git "$repo"
fi
git -C "$repo" fetch --quiet --force --tags origin

# Stable releases only (vX.Y.Z), oldest first.
git -C "$repo" tag -l 'v*' | grep -E '^v[0-9]+\.[0-9]+\.[0-9]+$' | sort -V > "$run/tags.txt"
grep -qx "$from" "$run/tags.txt" || { echo "PASEO ERROR: tag $from not found in getpaseo/paseo"; exit 2; }
sed -n "/^$(printf '%s' "$from" | sed 's/\./\\./g')\$/,\$p" "$run/tags.txt" | sed 1d > "$run/new.txt"
echo "mode: $mode"
echo "baseline: v$baseline (package.json, @getpaseo/plugin)"
echo "last checked: ${last:-none, starting from the baseline}"
if [ ! -s "$run/new.txt" ]; then
  echo "new releases: none"
  exit 0
fi
newest=$(tail -n 1 "$run/new.txt")
echo "new releases: $(tr '\n' ' ' < "$run/new.txt")"
echo "range: $from..$newest (impact judged against v$baseline)"

nottests=":(exclude)*.test.ts"
translations=":(exclude)*.zh-CN.md"
diffs() { # from, to, file, paths...
  a=$1; b=$2; out=$3; shift 3
  git -C "$repo" diff "$a" "$b" -- "$@" "$nottests" "$translations" > "$run/$out"
  git -C "$repo" diff --stat=200 "$a" "$b" -- "$@" "$nottests" "$translations" > "$run/${out%.diff}.stat"
  printf '%-22s %6s lines, %s\n' "$out" "$(wc -l < "$run/$out")" "$(tail -n 1 "$run/${out%.diff}.stat" | sed 's/^ *//')"
}
plugin_api="packages/plugin/src"
protocol="packages/protocol/src"
host="packages/server/src/server/plugins packages/server/src/server/agent/agent-manager.ts
  packages/server/src/server/agent/system-prompt.ts
  packages/server/src/server/agent/providers/codex-app-server-agent.ts
  packages/server/src/server/agent/providers/claude/agent.ts packages/server/src/server/session.ts
  packages/client/src/daemon-client-core.ts
  packages/server/src/server/agent/directory.ts packages/server/src/server/agent/idle-runtime-cleanup
  packages/server/src/server/agent/agent-projections.ts packages/app/src/plugins/settings
  packages/app/src/plugins/surface-screen.tsx packages/app/src/components/left-sidebar.tsx
  packages/app/src/plugins/registry.ts packages/app/src/i18n/locales.ts packages/app/src/plugins/host-navigation.ts
  packages/app/src/plugins/navigation.ts
  packages/app/src/plugins/host-navigation-model.ts packages/app/src/plugins/sidebar-items
  packages/app/src/plugins/command-center packages/app/src/components/schedules/schedule-form-sheet.tsx"
cli_schedule="packages/cli/src/commands/schedule packages/cli/src/output packages/server/src/server/session/schedule"
schedule_service="packages/server/src/server/schedule"
# (5) Security premises: Paseo's own statements (docs) and the code behind agent tools, MCP injection,
# permissions, archive, notifications and the daemon config. Plugin rights are in host.diff.
security="README.md SECURITY.md public-docs/security.md public-docs/mcp.md public-docs/configuration.md
  public-docs/plugins public-docs/schedules.md public-docs/workspaces.md
  docs/permissions.md docs/notifications.md docs/plugins.md
  packages/server/src/server/agent/paseo-tool-policy.ts packages/server/src/server/agent/mcp-server.ts
  packages/server/src/server/agent/mcp-shared.ts packages/server/src/server/agent/runtime-mcp-config.ts
  packages/server/src/server/agent/unattended-permission-policy.ts
  packages/server/src/server/agent/permission-response.ts
  packages/server/src/server/agent-attention-policy.ts packages/server/src/server/daemon-config-store.ts
  packages/server/src/server/tools-config.ts packages/server/src/server/config.ts
  packages/server/src/server/workspace-archive-service.ts
  packages/server/src/server/workspace-archive-operations.ts packages/app/src/hooks/use-client-activity.ts"

echo "diffs in $run (each with a .stat file: read the stat first, then only the hunks you need):"
# shellcheck disable=SC2086
{
  diffs "$from" "$newest" plugin-api.diff $plugin_api
  diffs "$from" "$newest" protocol.diff $protocol
  diffs "$from" "$newest" host.diff $host
  diffs "$from" "$newest" cli-schedule.diff $cli_schedule
  diffs "$from" "$newest" schedule-service.diff $schedule_service
  diffs "$from" "$newest" security.diff $security
}
# Release notes and npm versions: data only.
# hits.txt: changed lines in the diffs that name something Switchboard uses (SKILL.md "Surface").
# Keep the pattern in step with that list.
surface='agent\.turn\.after|[Aa]ppendSystemPrompt|InstructionSnapshots|findWorkspace|projectKey|finalize(Foreground|Stream)Turn|[Ll]ifecycle = |agent\.open\.before|PluginHook|PluginServerContext|PluginClientContext|PluginNotifications|PluginRpc|defineRpc|useRpc|PluginSettings|defineSettings|useSettings|Settings(Action|Card|Input|Row|Section|Select|State|Switch)|PluginSurfaceProps|PluginTheme|Modal|agents\.(ref|list|create)|includeArchived|"created_at"|idleRuntimeCleanup|IDLE_PERIOD|lastStatus|addSettingsScreen|openSettings|buildPluginSettingsRoute|scope: "device"|device-settings|addScreen|PluginScreenProps|PluginSidebarItemProps|openAgent|openScreen|PluginNavigableHostProps|PluginHostNavigation|addSidebarFooterItem|SidebarRow|ExternalLink|copyText|useToast|addCommandCenterItem|defineTranslations|useTranslation|SUPPORTED_LANGUAGES|localeSource|SidebarViewSlot|prepareAgentMessage|provisionalTitle|setMetadata|\.send\(|archive|timeline|refetch|projects\.list|workspaces\.ref|providers\.snapshot|notifications|[Ss]uppressed|PluginSessionOpenCapabilities|capabilitiesChanged|registerSettings|--cwd|--cron|--timezone|--provider|--mode|--expires-in|archive-on-finish|--name|schedule (create|ls|delete|inspect)|formatCadence|formatDurationMs|lastRunAt|nextRunAt|Archive on finish|archiveOnFinish|paseo\.schedule-(run|id)|paseoTools|paseo-tool-policy|tools\.enabled|injectIntoAgents|unattended|always.?allow|sandbox|ignore-scripts|omit=dev'
for f in "$run"/*.diff; do
  SURFACE=$surface awk -v d="$(basename "$f")" '
    /^\+\+\+ b\// { file = substr($0, 7); next }
    /^(\+\+\+|---) / { next }
    /^[+-]/ && $0 ~ ENVIRON["SURFACE"] { print d " " file ": " substr($0, 1, 200) }' "$f"
done > "$run/hits.txt"
printf '%-22s %6s lines\n' "hits.txt" "$(wc -l < "$run/hits.txt")"
# notes.txt: per new release, only the note lines that mention what the watch asks about.
if curl -fsS --max-time 30 'https://api.github.com/repos/getpaseo/paseo/releases?per_page=30' > "$run/releases.json"; then
  node -e '
    const fs = require("fs");
    const tags = new Set(fs.readFileSync(process.argv[2], "utf8").split("\n").filter(Boolean));
    const re = /plugin|hook|schedul|permission|archiv|notif|secur|sandbox|mcp|tool|break|remov|deprecat|rename/i;
    for (const r of JSON.parse(fs.readFileSync(process.argv[1], "utf8"))) {
      if (!tags.has(r.tag_name)) continue;
      const lines = String(r.body || "").split("\n").filter((l) => re.test(l));
      console.log("## " + r.tag_name + "\n" + lines.join("\n"));
    }' "$run/releases.json" "$run/new.txt" > "$run/notes.txt"
  printf '%-22s %6s lines\n' "notes.txt" "$(wc -l < "$run/notes.txt")"
else
  echo "WARN: release notes not read (api.github.com)"
fi
curl -fsS --max-time 30 'https://registry.npmjs.org/@getpaseo%2fplugin' \
  | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const p=JSON.parse(s);console.log(JSON.stringify({distTags:p["dist-tags"],time:p.time},null,1))})' \
  > "$run/npm-plugin.json" || echo "WARN: npm registry not read"
npm_latest=$(node -p "require(process.argv[1]).distTags.latest" "$run/npm-plugin.json" 2>/dev/null || true)
echo "newest: $newest"
echo "build against: ${npm_latest:-unknown} (npm latest)"
