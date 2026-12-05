#!/bin/sh
# Collects what changed in Paseo since the last checked release, for the paseo-watch skill.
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
if [ -f "$work/state.json" ]; then
  last=$(node -p "JSON.parse(require('fs').readFileSync(process.argv[1], 'utf8')).lastChecked || ''" "$work/state.json")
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
nottests2=":(exclude)*.e2e.test.ts"
diff_to() { # file, paths...
  out=$1; shift
  git -C "$repo" diff "$from" "$newest" -- "$@" "$nottests" "$nottests2" > "$run/$out"
  printf '%-22s %6s lines  (%s)\n' "$out" "$(wc -l < "$run/$out")" "$*"
}
echo "diffs in $run:"
diff_to plugin-api.diff packages/plugin/src
diff_to protocol.diff packages/protocol/src
diff_to host.diff packages/server/src/server/plugins
diff_to cli-schedule.diff packages/cli/src/commands/schedule packages/cli/src/output packages/server/src/server/session/schedule
diff_to schedule-service.diff packages/server/src/server/schedule

# (3) Does the plugin API know schedules now?
git -C "$repo" grep -n -i -E 'schedule' "$newest" -- packages/plugin/src "$nottests" "$nottests2" ':(exclude)packages/plugin/src/server/acp-internal' \
  > "$run/plugin-schedule-hits.txt" || true
printf '%-22s %6s lines\n' "plugin-schedule-hits.txt" "$(wc -l < "$run/plugin-schedule-hits.txt")"

# Release notes and npm versions: data only.
curl -fsS --max-time 30 'https://api.github.com/repos/getpaseo/paseo/releases?per_page=30' > "$run/releases.json" \
  || echo "WARN: release notes not read (api.github.com)"
curl -fsS --max-time 30 'https://registry.npmjs.org/@getpaseo%2fplugin' \
  | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const p=JSON.parse(s);console.log(JSON.stringify({distTags:p["dist-tags"],time:p.time},null,1))})' \
  > "$run/npm-plugin.json" || echo "WARN: npm registry not read"
echo "newest: $newest"
