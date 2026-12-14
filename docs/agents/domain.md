# Domain docs

How the engineering skills use this repo's domain documentation.

## Before exploring, read these

- **`GLOSSARY.md`** at the repo root: the binding spec (`AGENTS.md`).
- **`docs/adr/`**: decisions that touch the area you work in. If the folder does not exist yet, proceed silently;
  `/domain-modeling` creates it when a decision is made.

## Use the glossary's vocabulary

When your output names a domain concept (in a ticket title, a refactor proposal, a hypothesis, a test name), use the
term as `GLOSSARY.md` defines it. Don't drift to synonyms the glossary avoids.

If the concept you need isn't in the glossary yet, either you're inventing language the project doesn't use
(reconsider) or there's a real gap (note it for `/domain-modeling`).

## Flag ADR conflicts

If your output contradicts an existing ADR, say so explicitly rather than silently overriding it:

> _Contradicts ADR-0007 (the decision's title), but worth reopening because…_
