// Notes on pair rules that cannot work, for the settings screen. Checked against the lists the form
// offers (`readLists`), so a rule the form could create gets no note. Information only: a note never
// changes which rules count; `pairRule` and the request path decide that.
import type { Lists, PairNoteKind, PairNotes } from "../shared/rpc";
import type { PairRule } from "../shared/settings";
import { pairNoteText } from "./texts";

/** Every reason `rule` cannot work under `lists`, in a fixed order. */
function noteKinds(rule: PairRule, lists: Lists): PairNoteKind[] {
  const kinds: PairNoteKind[] = [];
  const project = (id: string) => lists.projects.find((p) => p.projectId === id);
  if (project(rule.fromProject) === undefined) kinds.push("from-unlisted");
  const to = project(rule.toProject);
  if (to === undefined) kinds.push("to-unlisted");
  // As the request path: without a root path no message agent can be started there.
  else if (!to.rootPath) kinds.push("to-no-root");
  // The lists hold enabled providers only, so a disabled one counts as not offered.
  const provider = lists.providers.find((p) => p.provider === rule.provider);
  if (provider === undefined) kinds.push("provider-not-offered");
  else if (!provider.models.some((m) => m.id === rule.model)) kinds.push("model-not-offered");
  return kinds;
}

/** Each rule, in order, with a note for every reason it cannot work. */
export function pairNotes(rules: readonly PairRule[], lists: Lists): PairNotes {
  return rules.map((rule) => ({
    rule: { ...rule },
    notes: noteKinds(rule, lists).map((kind) => ({ kind, text: pairNoteText[kind] })),
  }));
}
