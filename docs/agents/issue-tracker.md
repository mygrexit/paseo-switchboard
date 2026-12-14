# Issue tracker: local markdown

The owner's own work (specs, tickets, parked ideas) lives as markdown files under `.scratch/`, which is in
`.gitignore` because the repo is public. GitHub Issues of `mygrexit/paseo-switchboard` are no longer used for it;
old issues stay as they are.

## Layout

- One folder per feature: `.scratch/<feature>/`, holding `spec.md` and one file per ticket
  (`ticket-<nn>-<slug>.md`). Ticket files start with a `Status:` line: `open`, `in-progress` or `resolved`.
- `.scratch/parked.md`: one line per parked idea or unfixed review remark.
- There are no triage labels. A ticket is ready when its file says so under `Status:`.

## Skills

- **Publish to the tracker** (`/to-spec`, `/to-tickets`): write the file as above.
- **Fetch a ticket**: read the file.
- **Close a ticket**: set its `Status:` line to `resolved`.

## Pull requests

Pull requests stay on GitHub, in English, short and neutral, with no attribution lines. Write the body to
`tmp/pr/<branch>.md`.

- **Open (draft)**: `gh api --method POST repos/mygrexit/paseo-switchboard/pulls -f title="..." -f head=<branch> -f base=main -F draft=true -F body=@tmp/pr/<branch>.md`.
- **Mark ready**: REST `PATCH` with `draft=false` answers 200 and changes nothing. Use GraphQL with the pull
  request's `node_id` (`gh api repos/mygrexit/paseo-switchboard/pulls/<n> --jq .node_id`):
  `gh api graphql -f query='mutation { markPullRequestReadyForReview(input: {pullRequestId: "<node_id>"}) { pullRequest { isDraft } } }'`.
  Confirm `isDraft` is `false` in the answer.
