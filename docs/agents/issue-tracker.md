# Issue tracker: GitHub (REST, one GraphQL mutation)

Issues and specs for this repo live as GitHub issues in `mygrexit/paseo-switchboard`. The token in this
environment lacks the scopes `gh issue …` and `gh pr …` need, so those commands fail. Use the REST API through
`gh api`, always prefixed with `AV_DEFAULT=AGENT_VAULT_PROXY`; the one exception is marking a pull request ready
(below). Never print or log the values of `AV_*` variables.

In the commands below, `R=repos/mygrexit/paseo-switchboard` and `GH="AV_DEFAULT=AGENT_VAULT_PROXY gh api"`
are shorthand; write the commands out in full.

## Writing style

Everything on GitHub is in English: issues, pull requests, comments and reports. Only the chat with the owner
is in German. Titles and bodies are short and neutral, and describe the work only. No attribution lines, no
mention of the tools that wrote the text. Write multi-line bodies to a file under `tmp/` and pass it with
`-F body=@tmp/<file>.md`.

## Conventions

- **Create an issue**: `$GH --method POST $R/issues -f title="..." -F body=@tmp/body.md [-f 'labels[]=<label>']`.
  The response's `.number` is the issue number, `.id` its database id.
- **Read an issue**: `$GH $R/issues/<n> --jq '{number, title, state, body, labels: [.labels[].name]}'`, comments
  with `$GH --paginate $R/issues/<n>/comments --jq '.[].body'`.
- **List issues**: `$GH --paginate "$R/issues?state=open&per_page=100[&labels=<label>]" --jq '.[] | select(.pull_request | not) | {number, title, labels: [.labels[].name]}'`.
  The REST list also returns pull requests; the `select` drops them.
- **Make an issue a sub-issue of a parent**: `$GH --method POST $R/issues/<parent>/sub_issues -F sub_issue_id=<child-db-id>`
  (database id: `$GH $R/issues/<child> --jq .id`). If that fails, put `Part of #<parent>` at the top of the child body.
- **Comment on an issue**: `$GH --method POST $R/issues/<n>/comments -F body=@tmp/comment.md`
- **Apply a label**: `$GH --method POST $R/issues/<n>/labels -f 'labels[]=<label>'`
- **Remove a label**: the GitHub service here allows no DELETE, so set the full list that remains:
  `$GH --method PATCH $R/issues/<n> -f 'labels[]=<label-to-keep>' …` (one `-f` per label). To remove the last
  label, write `{"labels": []}` to a file under `tmp/` and send it with `--input <file>`.
- **Close**: comment first, then `$GH --method PATCH $R/issues/<n> -f state=closed -f state_reason=completed`
  (`not_planned` for won't-fix).
- **Open a pull request**: `$GH --method POST $R/pulls -f title="..." -f head=<branch> -f base=main -F draft=true -F body=@tmp/pr/<branch>.md`.
- **Mark a pull request ready**: REST answers `PATCH $R/pulls/<n> -F draft=false` with 200 and leaves the pull
  request a draft. Use the GraphQL mutation with the pull request's `node_id` (`$GH $R/pulls/<n> --jq .node_id`):
  `$GH graphql -f query='mutation { markPullRequestReadyForReview(input: {pullRequestId: "<node_id>"}) { pullRequest { isDraft } } }'`.
  Confirm `isDraft` is `false` in the answer.

## Pull requests as a triage surface

**PRs as a request surface: no.** _(Set to `yes` if this repo treats external PRs as feature requests; `/triage` reads this flag.)_

When set to `yes`, PRs run through the same labels and states as issues, using REST:

- **Read a PR**: `$GH $R/pulls/<n>` and `$GH $R/pulls/<n>/files` for the diff.
- **List external PRs for triage**: `$GH --paginate "$R/pulls?state=open" --jq '.[] | select(.author_association | IN("OWNER","MEMBER","COLLABORATOR") | not) | {number, title, author: .user.login, author_association, labels: [.labels[].name]}'`.
- **Comment / label / close**: the issue endpoints above work for PR numbers too.

GitHub shares one number space across issues and PRs: `$GH $R/issues/<n>` returns both, and a PR carries a
`pull_request` field.

## When a skill says "publish to the issue tracker"

Create a GitHub issue as above.

## When a skill says "fetch the relevant ticket"

Read it as in **Read an issue** above.

## Wayfinding operations

Used by `/wayfinder`. The **map** is a single issue with **child** issues as tickets.

- **Map**: a single issue labelled `wayfinder:map`, holding the Notes / Decisions-so-far / Fog body.
- **Child ticket**: an issue linked to the map as a sub-issue (see above); otherwise listed in a task list in the
  map body with `Part of #<map>` at the top of the child body. Labels: `wayfinder:<type>`
  (`research`/`prototype`/`grilling`/`task`). Once claimed, the ticket is assigned to the driving dev.
- **Blocking**: native issue dependencies:
  `$GH --method POST $R/issues/<child>/dependencies/blocked_by -F issue_id=<blocker-db-id>`. GitHub reports
  `issue_dependencies_summary.blocked_by` (open blockers only). Where dependencies aren't available, put a
  `Blocked by: #<n>, #<n>` line at the top of the child body. A ticket is unblocked when every blocker is closed.
- **Frontier query**: list the map's open children (`$GH $R/issues/<map>/sub_issues`), drop any with an open
  blocker or an assignee; first in map order wins.
- **Claim**: `$GH --method POST $R/issues/<n>/assignees -f 'assignees[]=mygrexit'`, the session's first write.
- **Resolve**: comment the answer, close the issue, then append a context pointer (gist + link) to the map's
  Decisions-so-far.
