# Switchboard for Paseo

A [Paseo](https://github.com/getpaseo/paseo) plugin that tidies up scheduled runs. For each schedule
you enable, it reads the first answer of every run. A run that answers `silent` is archived, with its
workspace when no other agent is in it. Every other run stays open for you to read.

Requires Paseo 0.18.2 or later. Plugin id `switchboard`, npm package `paseo-switchboard`.

## Set up

1. Install the plugin in Paseo.
2. Open **Settings → Switchboard** and add the IDs of the schedules to handle. The page offers the
   schedule IDs it sees on open run agents, or take them from `paseo schedule ls`.
3. Turn **Archive on finish** off for those schedules. Otherwise Paseo archives each run itself and
   Switchboard leaves it alone.

## Answer protocol for scheduled runs

The first non-empty line of a run's first answer decides:

- `silent` (any case, surrounding whitespace and one trailing full stop allowed): nothing to report;
  the run is archived.
- Anything else is a report and stays open. Report lines of the form `<n> [deadline] [reply] [info]`
  (a number from 1 to 99 and up to three distinct tags) are the documented format for reports.

Text that only resembles `silent`, such as `**silent**`, `` `silent` ``, `silently` or `silent – but`,
counts as a report, so nothing with content is archived.

## What is never touched

- Runs of schedules you did not enable, background agents and subagents.
- Runs that failed, were canceled, wait on a permission, are already archived, or have more than one
  turn (for example because you already replied).
- The project folder on disk.

Each run is handled at most once, also across restarts: the plugin marks it with the metadata entry
`switchboard/handled` before it acts.

## Development

```sh
npm ci
npm run typecheck
npm test
npm run build:check
```

Tests drive the plugin's server entry against a fake Paseo host (`test/harness.ts`). The build check
compiles the plugin with Paseo's own compiler.

## License

MIT
