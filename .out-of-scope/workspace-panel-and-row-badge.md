# A workspace panel or workspace row badge

Switchboard shows nothing inside a workspace: no workspace panel and no workspace row badge. Everything it has to
show the owner is on its settings page, and pushes reach the owner where a report needs attention.

## Why this is out of scope

The settings page answers what the owner needs to know: whether each stage is on and works, with the reason when it
does not, and per project which pairs, own-project switch, stage-3 rules and agent schedules apply. A panel or badge
in every workspace would show the same facts a second time, in a place the owner opens for other work.

It would also cost more than it gives:

- **More reads of Paseo.** A panel or badge is drawn for every workspace that is open or listed, so the plugin
  would read Paseo's lists and the `paseo` CLI far more often than the settings page does, each read under its
  time limit and each a way for a slow Paseo to make the app slow.
- **New state.** The interesting content, such as "the last handled runs" of a project, does not exist today. Stage 1
  marks a run agent and keeps no history. Showing one means recording handled runs, which goes against keeping
  state to a minimum.
- **Untested surface.** Tests reach the plugin through its server entry; the only client code they may reach is
  the settings page's pure draft logic (#59). A panel and a badge would be more client code that nothing checks.

What a workspace needs from Switchboard is already there: a report run stays open in its workspace and sends a push;
a message agent carries its framing; an agent schedule's creation sends a push that opens the settings page.

## Prior requests

- #53: "Settings screen: status first, settings per project, one save model" (an open question of that issue)
