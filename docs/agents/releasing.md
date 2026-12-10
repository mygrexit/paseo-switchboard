# Releasing

1. On a branch, bump `version` in `package.json` and `package-lock.json`; the owner merges the pull request.
2. On the owner's OK, tag the merge commit `vX.Y.Z` (equal to the package version), push the tag and create the GitHub release on it.
3. The tag starts `publish.yml`: typecheck, tests and build check, then `npm stage publish` through npm trusted publishing (no token); a version already on npm is skipped.
4. The owner approves the staged version on npmjs.com with 2FA; only then is it live. `npm login` and `npm publish` are never run by an agent.
