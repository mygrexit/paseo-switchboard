# Looking for and archiving message agents left open

Switchboard does not look for message agents that stayed open without a thread record, and does not archive
them, neither at start, nor at a request, nor at stop. Such an agent is left when the plugin stops while it
handles a message (after the create, before the record is written or the agent is archived), or when Paseo
refuses the archive of an agent the plugin discards, including one created or sent its message after the time
limit. The README says how to recognize such an agent and that the owner archives it by hand.

## Why this is out of scope

**The label is no proof.** The label `switchboard.from-project` does not show that the plugin created the agent.
Agents with Paseo's agent tools may set any label on agents they create or update (Paseo 0.18.2 has no guard; from
0.19.1 on, any label that does not start with `paseo.`; see `docs/agents/paseo-facts.md`), so a sweep by label
could archive agents the plugin never made.

**An effect outside any request.** A sweep at start would archive agents without a request deciding it. Every
other effect of the plugin follows from one request, decided on its own.

**New state.** A sweep bound to agents the plugin made would need an entry in the private folder for every
message, written before the create and cleared after, kept and cleared like the pending clean-ups of stage 3.
That is state for every message to cover a case that hardly occurs.

**Small harm.** A left schedule runs again and again; a left message agent does nothing unless it already got
its message, and it cannot reply, because it has no thread record.

## Prior requests

- #67: "A message agent can stay open after a stop mid-message or a refused archive"
