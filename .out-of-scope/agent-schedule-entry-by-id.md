# An agent schedule's entry enables it by its ID alone

The settings list `schedules` holds an entry for an agent schedule while its push is off (and 0.4.0 left entries with
push on). Stage 1 takes any entry as one of the owner's enabled schedules by its ID alone, without the mark check, so a
run of that schedule placed in another project than its mark's would be tidied up too: archived when it answers
`silent`, else a report with its push off. 0.4.0 behaved the same.

## Why this is out of scope

**It needs a run in another project.** Paseo places a schedule's runs in the project of its working directory, the
mark's project for an agent schedule. Moving a run, or creating one elsewhere under the schedule's ID, needs Paseo's
agent tools, which the docs keep recommending closed for isolated projects.

**It gives no rights.** Tidying up archives only silent runs, which stay readable in Paseo's archive, and pushes are
built from fixed texts.

**Closing it costs a list read per run.** Telling an agent schedule's entry from an owner's needs Paseo's schedule list
on every run of a schedule with an entry, and a failed read would then have to leave the owner's own schedules alone.
