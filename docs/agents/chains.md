# Chains

A **chain** is a run of tickets built one on top of the other, each ticket with its own branch and its own pull
request. It is how `/implement-spec` runs here when the owner asks for tickets as a chain: the chain's tip
stands in for the integration branch, and no merger is needed.

## Steps

1. Order the tickets so every ticket comes after the tickets it builds on.
2. Per ticket, one implementer in its own worktree. Its branch starts at the previous ticket's branch (`main`
   for the first). It writes the pull request text to `tmp/pr/<branch>.md` in its own worktree, pushes the
   branch, and ends its report with a handoff entry. Done when the branch is pushed, its checks are green, and
   the GLOSSARY and the README say what its code does (see "GLOSSARY in step").
3. The main agent copies the text to `tmp/pr/` of the main checkout, opens a draft pull request against `main`,
   and appends the handoff entry to `tmp/notes/`. The next implementer starts on that branch once the pull
   request's CI is green and each GLOSSARY question of the report is decided on the owner side. A red CI goes
   back to the branch that brought the failing code or test: fixed there and merged forward into every branch
   built on it.
4. After the last ticket, the code review runs over `main..<tip>`. Its findings become one more link, the
   review fixes. Then every pull request of the chain is marked ready (see `issue-tracker.md`).
5. Once the owner merged the chain, delete its handoff entries from `tmp/notes/`. Anything in them that stays
   true and that the code does not say moves into the repo first (`testing.md`, `GLOSSARY.md`, a doc comment). A
   class named in them or in a pull request text is in `CODING_STANDARDS.md` "Classes" by then, under the rule
   at the top of that section.

## GLOSSARY in step

The GLOSSARY is normative, so it stays true at every link, not only after the review:

- A link that changes behaviour searches the GLOSSARY and the README for the terms of that behaviour, not only
  the entries its ticket names, and makes each sentence say what its code does. A sentence it leaves as it is,
  because the ticket does not decide it, is a question in its report.
- A link that puts GLOSSARY text in place ahead of the code (a glossary pass) checks every sentence it writes
  against the code on its own tip. A sentence the code does not do yet names the link that builds it, in the Merge
  Danger; every other sentence holds already, or the pass changes it.
- The term test (`test/avoid-terms.test.ts`) covers the _Avoid_ lists; a new _Avoid_ entry gets its case there.

## Handoff entry

At most about five lines. It holds facts a later implementer needs that the code, the GLOSSARY and the pull
request text do not say, and the checks still open on the VM. Test counts, file lists and summaries of the change
are left out: the pull request text has them.

## Pull request text

The texts of pull requests #20 (a link) and #28 (the review fixes) are the model. The first lines are `Closes #<n>` and
`Chain #<first> → #<last>: builds on #<previous PR> (contains its commits). Merge after #<previous PR>.`, then
Summary, Evidence (test counts) and Merge Danger.
