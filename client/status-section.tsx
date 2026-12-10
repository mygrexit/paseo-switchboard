import { SettingsAction, SettingsCard, SettingsRow, SettingsSection } from "@getpaseo/plugin/client/ui";
import type { PairNotes } from "../shared/rpc";
import type { Settings } from "../shared/settings";
import { LISTENER_UNREAD, STAGE2_OFF, stage3Projects, unlistedIds } from "./draft";
import type { ListenerStatusResult as ListenerStatus, Read, ScheduleList } from "./reads";
import { SaveCard, usePage } from "./save";
import { count, StatusPill, type Tone } from "./visuals";

/** A stage's row: off, working, problem, or checking while a read it needs is under way. */
interface StageStatus {
  status: "off" | "working" | "problem" | "checking";
  reason: string;
}

const PILLS: Record<StageStatus["status"], { tone: Tone; label: string }> = {
  off: { tone: "muted", label: "Off" },
  working: { tone: "success", label: "Working" },
  problem: { tone: "danger", label: "Problem" },
  checking: { tone: "muted", label: "Checking" },
};

const CHECKING: StageStatus = { status: "checking", reason: "…" };

const STATUS_INFO =
  "Whether each stage is on and works, from the saved settings and the plugin's own checks. " +
  "Read when the page opens, when what they check changes and on Refresh.";

/** Stage 1: off without an enabled schedule; a problem when Paseo's schedule list lacks one or could not be read. */
function stage1(values: Settings, list: Read<ScheduleList>): StageStatus {
  const ids = values.schedules.map((s) => s.scheduleId);
  const enabled = ids.filter((id) => id.trim() !== "").length;
  if (enabled === 0) return { status: "off", reason: "No schedule is enabled." };
  if (list.state === "reading") return CHECKING;
  if (list.state === "failed") return { status: "problem", reason: "The schedule list could not be read." };
  if (!list.value.listed) {
    return { status: "problem", reason: "Paseo's schedule list could not be read; see the plugin log." };
  }
  const unlisted = unlistedIds(ids, list.value.schedules).length;
  if (unlisted > 0) return { status: "problem", reason: `Paseo does not list ${count(unlisted, "enabled schedule")}.` };
  return { status: "working", reason: `Handles ${count(enabled, "enabled schedule")}.` };
}

/** Stage 2: off while switched off; working only while the listener listens and every pair rule checked clean. */
function stage2(values: Settings, listener: Read<ListenerStatus>, pairs: Read<PairNotes>): StageStatus {
  if (!values.stage2Enabled) return { status: "off", reason: STAGE2_OFF };
  if (listener.state === "reading" || pairs.state === "reading") return CHECKING;
  if (listener.state === "failed") return { status: "problem", reason: LISTENER_UNREAD };
  if (listener.value.state === "not-listening") return { status: "problem", reason: `${listener.value.text}.` };
  if (listener.value.state === "off") {
    return { status: "problem", reason: "Not listening: the saved settings may not be applied yet." };
  }
  if (pairs.state === "failed") return { status: "problem", reason: "The pair rules could not be checked." };
  const noted = pairs.value.filter((r) => r.notes.length > 0).length;
  if (noted > 0) return { status: "problem", reason: `${count(noted, "pair rule")} cannot work; see Projects.` };
  return { status: "working", reason: `${listener.value.text}.` };
}

/** Stage 3: off unless stage 2 is on and a project has it on; then it works only while the listener listens. */
function stage3(values: Settings, listener: Read<ListenerStatus>): StageStatus {
  if (!values.stage2Enabled) return { status: "off", reason: STAGE2_OFF };
  // The same count as the stage-3 row (`stage3State`), so the two cannot disagree.
  const projects = stage3Projects(values).length;
  if (projects === 0) return { status: "off", reason: "No project has stage 3 on." };
  if (listener.state === "reading") return CHECKING;
  if (listener.state === "failed") return { status: "problem", reason: LISTENER_UNREAD };
  const where = `On in ${count(projects, "project")}`;
  if (listener.value.state !== "listening") return { status: "problem", reason: `${where}, but the listener is not listening.` };
  return { status: "working", reason: `${where}.` };
}

/**
 * The page's first section: one row per stage with a pill and a reason, Refresh, and the save card.
 * Status comes only from the saved settings and the page's status reads (`client/reads.tsx`), which the
 * other sections show too; Refresh reads all of them again.
 */
export function StatusSection() {
  const { values, theme, reads } = usePage();

  const rows: [string, StageStatus][] = [
    ["Stage 1: archive silent runs", stage1(values, reads.schedules)],
    ["Stage 2: messages between projects", stage2(values, reads.listener, reads.pairNotes)],
    ["Stage 3: schedules by agents", stage3(values, reads.listener)],
  ];

  return (
    <SettingsSection title="Status" info={STATUS_INFO}>
      <SettingsCard>
        {rows.map(([label, { status, reason }]) => (
          <SettingsRow key={label} label={label} hint={reason}>
            <StatusPill {...PILLS[status]} theme={theme} />
          </SettingsRow>
        ))}
        <SettingsAction label="Read every status again" actionLabel="Refresh" onPress={reads.refresh} />
      </SettingsCard>
      <SaveCard />
    </SettingsSection>
  );
}
