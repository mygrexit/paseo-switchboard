# Narrowing the window of stage 1's last check

Stage 1 keeps the last check before an archive as it is: three Paseo reads in a row (the agent, the settings,
the timeline), then the archive call. A change made after the read that would have shown it is not seen, and
the run is archived. The README and the GLOSSARY ("Last check") say so.

## Why this is out of scope

**The window cannot be closed.** Paseo has no lock on an agent and no compare-and-set on an archive. Whatever
the plugin reads, something can change between that read and the archive call. Every order of the reads has a
case that is not seen. A test like the one in #99 fails for every order.

**The current order already puts the costly change last.** The change that would do harm is a second turn: the
owner or another agent writing into the run's chat, so that a chat in use is archived. The timeline read shows
it, and that read is already the last one, so its window is that one read. The second read covers the owner
disabling the schedule. If that change is missed, a run is archived that was silent and belonged to an enabled
schedule when it was first decided. That is what the owner's settings asked for a moment earlier.

**The other orders move the window, they do not shrink it.**

- Reading the settings last would shorten the window for a disable but lengthen it for a second turn, which is
  the case that costs more.
- Starting the three reads together would make every read's window as long as the slowest read. For the
  timeline, which today only has its own read as its window, that is longer. It would also need a second way
  to make the decision next to the first one, or the first decision would read the timeline of every agent's
  turn, scheduled or not.

**In practice the window is short.** Each read is a local call into the Paseo daemon. Usually that takes
milliseconds. The 10-second limit is the worst case, and a read that goes over it keeps the run.

## A run opened again before its workspace decision

The workspace decision after the run's archive (GLOSSARY "Workspace protection") does not check that the run is
still archived. A run Paseo opens again in that moment would have its workspace archived and be archived again.
This is accepted: it needs a delivery or an owner action within milliseconds after the archive. A delivery
queued during the run's turn arrives at the turn's end, before the archive, where the last check sees the second
turn.

## Prior requests

- #99: "Stage 1: a change during the last check's own reads is not seen; decide whether to narrow the window"
- #145: finding 1 of the code review of `review-end` (c4c5b38), a run opened again between its archive and the
  workspace decision
