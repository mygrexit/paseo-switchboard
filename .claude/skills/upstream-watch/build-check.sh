#!/bin/sh
# Builds Switchboard against another @getpaseo/plugin version, for the upstream-watch skill.
# Usage: sh build-check.sh <version>   (for example 0.19.3 or 0.20.0-beta.1)
#
# Works in a throwaway copy, tmp/upstream-watch/build/<version>/ of the main checkout (git-ignored): HEAD of
# main is exported there, the lockfile's dependencies installed, and @getpaseo/plugin with its peers
# @getpaseo/client and @getpaseo/protocol raised to <version>, plus any peer <version> pins exactly.
# Every npm step runs with --ignore-scripts, so no install script of any package runs. Nothing in the main
# checkout changes; earlier copies are removed first. Then typecheck, check:rules, tests, build check
# (Paseo's own compiler at <version>) and `npm audit --omit=dev --audit-level=high` run in the copy, each
# with its result.
#
# Network: registry.npmjs.org, directly.
set -u

version=${1:?usage: build-check.sh <version>}
case "$version" in *[!0-9A-Za-z.-]*) echo "ERROR: not a version: $version"; exit 2 ;; esac

main=$(dirname "$(git rev-parse --path-format=absolute --git-common-dir)")
copy="$main/tmp/upstream-watch/build/$version"
log="$main/tmp/upstream-watch/build/$version.log"
# One copy at a time: the copies of earlier runs go, the compiler caches (compiler-*) stay.
mkdir -p "$main/tmp/upstream-watch/build"
find "$main/tmp/upstream-watch/build" -mindepth 1 -maxdepth 1 -type d ! -name 'compiler-*' -exec rm -rf {} +
mkdir -p "$copy"
: > "$log"

git -C "$main" archive main | tar -x -C "$copy" || { echo "ERROR: export of main failed"; exit 2; }
cd "$copy" || exit 2

quiet="--no-audit --no-fund --loglevel=error --ignore-scripts"
# shellcheck disable=SC2086
npm ci $quiet >> "$log" 2>&1 || { echo "ERROR: npm ci failed (see $log)"; exit 2; }
# A peer that <version> pins to one exact version (0.20.3 pins zod) and that Switchboard also lists is
# installed at that version: raising the pin is part of every Paseo update, not a break. Names and
# versions from the registry are data: only a plain package name and an exact x.y.z pass.
pins=$(npm view "@getpaseo/plugin@$version" peerDependencies --json 2>> "$log" | node -e '
  let s = ""; process.stdin.on("data", (d) => (s += d)).on("end", () => {
    const peers = JSON.parse(s || "{}");
    const own = JSON.parse(require("fs").readFileSync("package.json", "utf8")).devDependencies;
    for (const [name, spec] of Object.entries(peers)) {
      if (!(name in own) || own[name] === spec) continue;
      const plain = /^(@[a-z0-9-]+\/)?[a-z0-9._-]+$/.test(name) && /^\d+\.\d+\.\d+$/.test(spec);
      if (plain) console.log(`${name}@${spec}`);
    }
  });') || { echo "ERROR: peers of @getpaseo/plugin@$version not read (see $log)"; exit 2; }
[ -z "$pins" ] || echo "pinned peers raised: $(echo $pins)"
# shellcheck disable=SC2086
npm install --no-save $quiet $pins \
  "@getpaseo/plugin@$version" "@getpaseo/client@$version" "@getpaseo/protocol@$version" \
  >> "$log" 2>&1 || { echo "RED install: @getpaseo/plugin@$version does not install next to Switchboard's dependencies (see $log)"; exit 1; }
# The build check reads the compiler version from package.json; the copy says <version>.
node -e 'const f=process.argv[1],p=JSON.parse(require("fs").readFileSync(f,"utf8"));p.devDependencies["@getpaseo/plugin"]=process.argv[2];require("fs").writeFileSync(f,JSON.stringify(p,null,2)+"\n")' \
  package.json "$version"

echo "build check against @getpaseo/plugin@$version in $copy"
red=0
step() { # name, command...
  name=$1; shift
  echo "== $name" >> "$log"
  if "$@" >> "$log" 2>&1; then echo "GREEN $name"; else echo "RED $name (see $log, section '== $name')"; red=1; fi
}
step typecheck npm run --silent typecheck
step check:rules npm run --silent check:rules
step test npm test --silent
step build:check env PASEO_COMPILER_DIR="$main/tmp/upstream-watch/build/compiler-$version" npm run --silent build:check
# Runtime dependencies only (what `npm install --omit=dev` puts on the VM), high and critical.
step "audit (runtime, high+)" npm audit --omit=dev --audit-level=high
exit $red
