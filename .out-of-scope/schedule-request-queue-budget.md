# A time budget for one schedule request in its project's queue

Switchboard does not cap how long a single `POST /schedules` may hold its sending project's queue beyond the time limits each call already has.

## Why this is out of scope

Every request runs in one serial queue per sending project, so a slow schedule request delays that project's next message or reply. Each CLI call already has a 30-second limit, so the wait is bounded: a request runs at most one `ls` (for the cap) and one `create`, about 60 seconds in total. Since #115 nothing is looked for after a failed create, so no further CLI call follows it.

The obvious ways to shorten it make the plugin less closed or add complexity for a case that does not happen in practice:

- Moving the create out of the queue would let a second request from the same project pass the cap on the same list before the first create is done.
- An extra overall budget would add a second timing mechanism next to the per-call limits.

## Prior requests

- #27: "Bound how long one schedule request can hold its project's queue"
