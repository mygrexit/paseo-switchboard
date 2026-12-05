import { useCallback, useEffect, useState } from "react";
import type { z } from "zod";
import { useRpc } from "@getpaseo/plugin/client";
import { SettingsAction, SettingsCard, SettingsRow, SettingsSection } from "@getpaseo/plugin/client/ui";
import { listenerStatusRpc, pairNotesRpc, scheduleNotesRpc, type PairNotes } from "../shared/rpc";
import { agentScheduleRules, type Settings } from "../shared/settings";
import { SaveCard, usePage } from "./save";
import { count, StatusPill, type Tone } from "./visuals";

type ListenerStatus = z.output<typeof listenerStatusRpc.output>;
type ScheduleNotes = z.output<typeof scheduleNotesRpc.output>;

/** One status read: under way, failed (never a guessed value), or its result. */
type Read<T> = { state: "reading" } | { state: "failed" } | { state: "read"; value: T };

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
const LISTENER_UNREAD = "The listener status could not be read.";

const STATUS_INFO =
  "Whether each stage is on and works, from the saved settings and the plugin's own checks. " +
  "Read when the page opens, after each save and on Refresh.";

/**
 * Reads `read()` while `active`, again whenever `key` changes. A read that fails gives "failed" and
 * nothing of its error. Only a result of the read for the current `key` counts: until it arrives the
 * read is "reading", so an earlier status never shows for a later one.
 */
function useRead<T>(read: () => Promise<T>, key: string, active: boolean): Read<T> {
  const [result, setResult] = useState<{ key: string; read: Read<T> } | null>(null);
  useEffect(() => {
    if (!active) return;
    let current = true;
    read().then(
      (value) => {
        if (current) setResult({ key, read: { state: "read", value } });
      },
      () => {
        if (current) setResult({ key, read: { state: "failed" } });
      },
    );
    return () => {
      current = false;
    };
  }, [read, key, active]);
  return result !== null && result.key === key ? result.read : { state: "reading" };
}

/** Stage 1: off without an enabled schedule; a problem when the schedule check notes one or could not run. */
function stage1(values: Settings, notes: Read<ScheduleNotes>): StageStatus {
  const enabled = values.schedules.filter((s) => s.scheduleId !== "").length;
  if (enabled === 0) return { status: "off", reason: "No schedule is enabled." };
  if (notes.state === "reading") return CHECKING;
  if (notes.state === "failed") return { status: "problem", reason: "The schedule check could not be read." };
  if (!notes.value.listed) {
    return { status: "problem", reason: "Paseo's schedule list could not be read; see the plugin log." };
  }
  if (notes.value.unlisted.length > 0) {
    return { status: "problem", reason: `Paseo does not list ${count(notes.value.unlisted.length, "enabled schedule")}.` };
  }
  return { status: "working", reason: `Handles ${count(enabled, "enabled schedule")}.` };
}

/** Stage 2: off while switched off; working only while the listener listens and every pair rule checked clean. */
function stage2(values: Settings, listener: Read<ListenerStatus>, pairs: Read<PairNotes>): StageStatus {
  if (!values.stage2Enabled) return { status: "off", reason: "Stage 2 is off." };
  if (listener.state === "reading" || pairs.state === "reading") return CHECKING;
  if (listener.state === "failed") return { status: "problem", reason: LISTENER_UNREAD };
  if (listener.value.state === "not-listening") return { status: "problem", reason: `${listener.value.text}.` };
  if (listener.value.state === "off") {
    return { status: "problem", reason: "Not listening: the saved settings may not be applied yet." };
  }
  if (pairs.state === "failed") return { status: "problem", reason: "The pair rules could not be checked." };
  const noted = pairs.value.filter((r) => r.notes.length > 0).length;
  if (noted > 0) return { status: "problem", reason: `${count(noted, "pair rule")} cannot work; see Allowed pairs.` };
  return { status: "working", reason: `${listener.value.text}.` };
}

/** Stage 3: off unless stage 2 is on and a project has it on; then it works only while the listener listens. */
function stage3(values: Settings, listener: Read<ListenerStatus>): StageStatus {
  if (!values.stage2Enabled) return { status: "off", reason: "Stage 2 is off." };
  const projects = Object.keys(values.agentSchedules).filter((id) => agentScheduleRules(values, id) !== null).length;
  if (projects === 0) return { status: "off", reason: "No project has stage 3 on." };
  if (listener.state === "reading") return CHECKING;
  if (listener.state === "failed") return { status: "problem", reason: LISTENER_UNREAD };
  const where = `On in ${count(projects, "project")}`;
  if (listener.value.state !== "listening") return { status: "problem", reason: `${where}, but the listener is not listening.` };
  return { status: "working", reason: `${where}.` };
}

/**
 * The page's first section: one row per stage with a pill and a reason, Refresh, and the save card.
 * Status comes only from the saved settings and the listener status, pair-note and schedule-note RPCs.
 */
export function StatusSection() {
  const page = usePage();
  const { values, theme } = page;
  const [round, setRound] = useState(0);
  const key = `${page.revision}:${round}`;

  const fetchListener = useRpc(listenerStatusRpc);
  const fetchPairNotes = useRpc(pairNotesRpc);
  const fetchScheduleNotes = useRpc(scheduleNotesRpc);
  const readListener = useCallback(() => fetchListener({}), [fetchListener]);
  const readPairNotes = useCallback(() => fetchPairNotes({}).then((r) => r.rules), [fetchPairNotes]);
  const readScheduleNotes = useCallback(() => fetchScheduleNotes({}), [fetchScheduleNotes]);

  const scheduled = values.schedules.some((s) => s.scheduleId !== "");
  const listener = useRead(readListener, key, values.stage2Enabled);
  const pairNotes = useRead(readPairNotes, key, values.stage2Enabled);
  const scheduleNotes = useRead(readScheduleNotes, key, scheduled);

  const rows: [string, StageStatus][] = [
    ["Stage 1: archive silent runs", stage1(values, scheduleNotes)],
    ["Stage 2: messages between projects", stage2(values, listener, pairNotes)],
    ["Stage 3: schedules by agents", stage3(values, listener)],
  ];

  return (
    <SettingsSection title="Status" info={STATUS_INFO}>
      <SettingsCard>
        {rows.map(([label, { status, reason }]) => (
          <SettingsRow key={label} label={label} hint={reason}>
            <StatusPill {...PILLS[status]} theme={theme} />
          </SettingsRow>
        ))}
        <SettingsAction label="Read every status again" actionLabel="Refresh" onPress={() => setRound((r) => r + 1)} />
      </SettingsCard>
      <SaveCard />
    </SettingsSection>
  );
}
