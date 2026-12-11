import { useTranslation } from "@getpaseo/plugin/client";
import { SettingsAction, SettingsCard, SettingsRow, SettingsSection } from "@getpaseo/plugin/client/ui";
import type { PairNotes } from "../shared/rpc";
import type { Settings } from "../shared/settings";
import { doubtedSchedules, LISTENER_UNREAD, pageTexts, stage3Projects, stage3State, unlistedIds, type PageSay } from "./draft";
import type { ListenerStatusResult as ListenerStatus, Read, ScheduleList } from "./reads";
import { SaveCard, usePage } from "./save";
import { Prose, StatusPill, type Tone } from "./visuals";

/** A task's row: off, on, a doubt below, needing attention, or checking while a read it needs is under way. */
interface TaskStatus {
  status: "off" | "working" | "doubt" | "problem" | "checking";
  reason: string;
}

const TONES: Record<TaskStatus["status"], Tone> = { off: "muted", working: "success", doubt: "warning", problem: "danger", checking: "muted" };

const CHECKING: TaskStatus = { status: "checking", reason: "…" };

/** Tidying up runs: off without an enabled schedule; a problem when Paseo's list lacks one or could not be read. */
function runs(values: Settings, list: Read<ScheduleList>, say: PageSay): TaskStatus {
  const ids = values.schedules.map((s) => s.scheduleId);
  const enabled = ids.filter((id) => id.trim() !== "").length;
  if (enabled === 0) return { status: "off", reason: say("status.noSchedule") };
  if (list.state === "reading") return CHECKING;
  if (list.state === "failed" || !list.value.listed) return { status: "problem", reason: say("status.listUnread") };
  const unlisted = unlistedIds(ids, list.value.schedules).length;
  if (unlisted > 0) return { status: "problem", reason: say("status.unlisted", { count: unlisted }) };
  const doubted = doubtedSchedules(values, list.value.schedules, new Date());
  if (doubted > 0) return { status: "doubt", reason: say("status.doubted", { count: doubted }) };
  return { status: "working", reason: say("status.tidies", { count: enabled }) };
}

/** Messages between projects: off while switched off; working only while the listener listens and every pair rule checked clean. */
function messages(values: Settings, listener: Read<ListenerStatus>, pairs: Read<PairNotes>, say: PageSay): TaskStatus {
  if (!values.stage2Enabled) return { status: "off", reason: say("status.off") };
  if (listener.state === "reading" || pairs.state === "reading") return CHECKING;
  if (listener.state === "failed") return { status: "problem", reason: LISTENER_UNREAD };
  if (listener.value.state === "not-listening") return { status: "problem", reason: `${listener.value.text}.` };
  if (listener.value.state === "off") return { status: "problem", reason: say("status.notApplied") };
  if (pairs.state === "failed") return { status: "problem", reason: say("status.pairsUnchecked") };
  const noted = pairs.value.filter((r) => r.notes.length > 0).length;
  if (noted > 0) return { status: "problem", reason: say("status.pairsBroken", { count: noted }) };
  return { status: "working", reason: `${listener.value.text}.` };
}

/** Schedules set by agents: as its own row says (`stage3State`); while on, it works only while the listener listens. */
function agentSchedules(values: Settings, listener: Read<ListenerStatus>, say: PageSay): TaskStatus {
  const state = stage3State(values, say);
  if (!values.stage2Enabled || stage3Projects(values).length === 0) return { status: "off", reason: state };
  if (listener.state === "reading") return CHECKING;
  if (listener.state === "failed") return { status: "problem", reason: LISTENER_UNREAD };
  if (listener.value.state !== "listening") {
    return { status: "problem", reason: say("status.notListening", { where: state.replace(/\.$/, "") }) };
  }
  return { status: "working", reason: state };
}

/**
 * The page's first section: what Switchboard does, one row per task with a pill and a reason, Refresh, and the save
 * card. Status comes only from the saved settings and the page's status reads (`client/reads.tsx`), which the other
 * sections show too; Refresh reads all of them again.
 */
export function StatusSection() {
  const { values, theme, reads } = usePage();
  const { t: say } = useTranslation(pageTexts);

  const rows: [string, TaskStatus][] = [
    [say("task.runs"), runs(values, reads.schedules, say)],
    [say("task.messages"), messages(values, reads.listener, reads.pairNotes, say)],
    [say("task.agentSchedules"), agentSchedules(values, reads.listener, say)],
  ];

  return (
    <SettingsSection title={say("overview.title")}>
      <SettingsCard>
        <Prose lines={[say("overview.intro")]} theme={theme} />
        {rows.map(([label, { status, reason }]) => (
          <SettingsRow key={label} label={label} hint={reason}>
            <StatusPill tone={TONES[status]} label={say(`pill.${status}`)} theme={theme} />
          </SettingsRow>
        ))}
        <SettingsAction label={say("overview.readAgain")} actionLabel={say("overview.refresh")} onPress={reads.refresh} />
      </SettingsCard>
      <SaveCard />
    </SettingsSection>
  );
}
