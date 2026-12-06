#!/bin/sh
# Collects what changed in Paseo since the last checked release, for the paseo-watch skill.
# Usage: sh collect.sh               (scheduled: from the last checked release in state.json)
#        sh collect.sh --from-baseline   (by hand before an update: from the version in package.json)
# Reads only; runs nothing from the Paseo sources it fetches. Writes to tmp/paseo-watch/ of the main
# checkout (git-ignored): the bare clone, and run/ with this run's diffs and release data. It never
# writes state.json; the skill does that once the run is done.
#
# Network: github.com, api.github.com (unauthenticated) and registry.npmjs.org, directly, not through
# the Agent Vault proxy (its GitHub service does not allow repositories outside mygrexit).
set -eu

main=$(dirname "$(git rev-parse --path-format=absolute --git-common-dir)")
work="$main/tmp/paseo-watch"
repo="$work/paseo.git"
run="$work/run"
mkdir -p "$work"
rm -rf "$run"
mkdir -p "$run"

baseline=$(node -p "require(process.argv[1]).devDependencies['@getpaseo/plugin']" "$main/package.json")
last=""
mode=scheduled
[ "${1:-}" = "--from-baseline" ] && mode=manual
lastpre=""
if [ "$mode" = scheduled ] && [ -f "$work/state.json" ]; then
  last=$(node -p "JSON.parse(require('fs').readFileSync(process.argv[1], 'utf8')).lastChecked || ''" "$work/state.json")
  lastpre=$(node -p "JSON.parse(require('fs').readFileSync(process.argv[1], 'utf8')).lastPre || ''" "$work/state.json")
fi
from=${last:-v$baseline}

if [ ! -d "$repo" ]; then
  git clone --quiet --bare --filter=blob:none https://github.com/getpaseo/paseo.git "$repo"
fi
git -C "$repo" fetch --quiet --force --tags origin

# Stable releases only (vX.Y.Z), oldest first.
git -C "$repo" tag -l 'v*' | grep -E '^v[0-9]+\.[0-9]+\.[0-9]+$' | sort -V > "$run/tags.txt"
grep -qx "$from" "$run/tags.txt" || { echo "ERROR: tag $from not found in getpaseo/paseo"; exit 2; }
sed -n "/^$(printf '%s' "$from" | sed 's/\./\\./g')\$/,\$p" "$run/tags.txt" | sed 1d > "$run/new.txt"
stable=$(tail -n 1 "$run/tags.txt")

# The newest pre-release of the next step (vX.Y.Z-alpha/beta/rc/next.N; canaries are left out) whose
# X.Y.Z is above the newest stable tag. Empty when there is none.
git -C "$repo" tag -l 'v*' | grep -E '^v[0-9]+\.[0-9]+\.[0-9]+-(alpha|beta|rc|next)' \
  | node -e '
    const base = (t) => t.slice(1).split("-")[0].split(".").map(Number);
    const above = (x, y) => { for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] > y[i]; return false; };
    let s = "";
    process.stdin.on("data", (d) => (s += d)).on("end", () => {
      const top = base(process.argv[1]);
      const l = s.split("\n").filter((t) => t && above(base(t), top));
      l.sort((x, y) => x.localeCompare(y, "en", { numeric: true }));
      if (l.length) console.log(l[l.length - 1]);
    });' "$stable" > "$run/pre.txt"
pre=$(cat "$run/pre.txt")

echo "mode: $mode"
echo "baseline: v$baseline (package.json, @getpaseo/plugin)"
echo "last checked: ${last:-none, starting from the baseline}"
if [ ! -s "$run/new.txt" ] && { [ -z "$pre" ] || [ "$pre" = "$lastpre" ]; }; then
  echo "pre-release: ${pre:-none}"
  echo "new releases: none"
  exit 0
fi
newest=$(tail -n 1 "$run/new.txt")
[ -n "$newest" ] || newest=$from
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
host="packages/server/src/server/plugins"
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
  packages/server/src/server/tools-config.ts packages/server/src/server/workspace-archive-service.ts
  packages/server/src/server/workspace-archive-operations.ts packages/app/src/hooks/use-client-activity.ts"

echo "diffs in $run (each with a .stat file: read the stat first, then only the hunks you need):"
if [ "$newest" != "$from" ]; then
  # shellcheck disable=SC2086
  {
    diffs "$from" "$newest" plugin-api.diff $plugin_api
    diffs "$from" "$newest" protocol.diff $protocol
    diffs "$from" "$newest" host.diff $host
    diffs "$from" "$newest" cli-schedule.diff $cli_schedule
    diffs "$from" "$newest" schedule-service.diff $schedule_service
    diffs "$from" "$newest" security.diff $security
  }
  # (3) Does the plugin API know schedules now?
  git -C "$repo" grep -n -i -E 'schedule' "$newest" -- packages/plugin/src "$nottests" ':(exclude)packages/plugin/src/server/acp-internal' \
    > "$run/plugin-schedule-hits.txt" || true
  printf '%-22s %6s lines\n' "plugin-schedule-hits.txt" "$(wc -l < "$run/plugin-schedule-hits.txt")"
fi
if [ -n "$pre" ] && [ "$pre" != "$lastpre" ]; then
  # Coming soon: everything above in one diff, from the newest stable release to the pre-release.
  # shellcheck disable=SC2086
  diffs "$stable" "$pre" pre.diff $plugin_api $protocol $host $cli_schedule $schedule_service $security
fi

# Release notes and npm versions: data only.
curl -fsS --max-time 30 'https://api.github.com/repos/getpaseo/paseo/releases?per_page=30' > "$run/releases.json" \
  || echo "WARN: release notes not read (api.github.com)"
curl -fsS --max-time 30 'https://registry.npmjs.org/@getpaseo%2fplugin' \
  | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const p=JSON.parse(s);console.log(JSON.stringify({distTags:p["dist-tags"],time:p.time},null,1))})' \
  > "$run/npm-plugin.json" || echo "WARN: npm registry not read"
npm_latest=$(node -p "require(process.argv[1]).distTags.latest" "$run/npm-plugin.json" 2>/dev/null || true)
npm_pre=""
[ -n "$pre" ] && npm_pre=$(node -p "Object.keys(require(process.argv[1]).time).includes(process.argv[2]) ? process.argv[2] : ''" \
  "$run/npm-plugin.json" "${pre#v}" 2>/dev/null || true)
echo "newest: $newest"
echo "pre-release: ${pre:-none}"
echo "build against: ${npm_latest:-unknown} (npm latest)${npm_pre:+, $npm_pre (pre-release)}"
