import { useCallback, useEffect, useMemo, useState } from "react";
import type { z } from "zod";
import { useRpc } from "@getpaseo/plugin/client";
import { listenerStatusRpc, listsRpc, pairNotesRpc, scheduleNotesRpc, type Lists, type PairNotes } from "../shared/rpc";
import type { Settings } from "../shared/settings";

export type ListenerStatusResult = z.output<typeof listenerStatusRpc.output>;
export type ScheduleNotes = z.output<typeof scheduleNotesRpc.output>;

/**
 * One status read: under way (with the value read before, for sections that should not jump), failed
 * with a fixed text (never a guessed value), or its result. A read under way never shows as its result.
 */
export type Read<T> = { state: "reading"; previous: T | null } | { state: "failed"; error: string } | { state: "read"; value: T };

/** The value read, or while a read is under way the one read before it; null when none or failed. */
export const latest = <T,>(read: Read<T>): T | null =>
  read.state === "read" ? read.value : read.state === "reading" ? read.previous : null;

/**
 * The page's status reads, each read once for the whole page and shared by the Status section and the
 * other sections, so they cannot disagree. `refresh` reads all of them again.
 */
export interface Reads {
  /** The stage-2 listener; read again after each save (from the plugin's memory). */
  listener: Read<ListenerStatusResult>;
  /** The notes on the pair rules; read again when the pairs change. */
  pairNotes: Read<PairNotes>;
  /** The enabled schedules Paseo does not list; read again when the enabled schedule IDs change, never while none is. */
  scheduleNotes: Read<ScheduleNotes>;
  /** Paseo's projects and providers; read again on refresh only. */
  lists: Read<Lists>;
  refresh(): void;
}

export const LISTENER_UNREAD = "The listener status could not be read";
const LISTS_UNREAD = "Paseo's projects and providers could not be read";
const PAIRS_UNCHECKED = "The pair rules could not be checked";
export const SCHEDULE_LIST_UNREAD = "Paseo's schedule list could not be read; see the plugin log";

/** The text of a failed read: the server's fixed error text, or `fallback`. */
const errorText = (fallback: string) => (e: unknown) => (e instanceof Error ? e.message : fallback);

/**
 * Reads `read()` while `active`, again whenever `key` changes. Only a result of the read for the current
 * `key` counts: until it arrives the read is "reading".
 */
function useRead<T>(read: () => Promise<T>, key: string, active: boolean, unread: (e: unknown) => string): Read<T> {
  const [result, setResult] = useState<{ key: string; read: Read<T> } | null>(null);
  useEffect(() => {
    if (!active) return;
    let current = true;
    read().then(
      (value) => {
        if (current) setResult({ key, read: { state: "read", value } });
      },
      (e: unknown) => {
        if (current) setResult({ key, read: { state: "failed", error: unread(e) } });
      },
    );
    return () => {
      current = false;
    };
    // `unread` only maps an error to a fixed text; a new one must not read again.
  }, [read, key, active]);
  return useMemo(() => {
    if (result !== null && result.key === key) return result.read;
    return { state: "reading", previous: result === null ? null : latest(result.read) };
  }, [result, key]);
}

/** The enabled schedule IDs the schedule check looks at: those that are not blank. */
const enabledIds = (values: Settings) => values.schedules.map((s) => s.scheduleId).filter((id) => id.trim() !== "");

/** The page's status reads for the saved `values` at `revision`; used once, by the page. */
export function useReads(values: Settings, revision: string): Reads {
  const [round, setRound] = useState(0);
  const fetchListener = useRpc(listenerStatusRpc);
  const fetchPairNotes = useRpc(pairNotesRpc);
  const fetchScheduleNotes = useRpc(scheduleNotesRpc);
  const fetchLists = useRpc(listsRpc);
  const readListener = useCallback(() => fetchListener({}), [fetchListener]);
  const readPairNotes = useCallback(() => fetchPairNotes({}).then((r) => r.rules), [fetchPairNotes]);
  const readScheduleNotes = useCallback(() => fetchScheduleNotes({}), [fetchScheduleNotes]);
  const readLists = useCallback(() => fetchLists({}), [fetchLists]);

  const ids = enabledIds(values);
  const listener = useRead(readListener, `${revision}:${round}`, true, () => LISTENER_UNREAD);
  const pairNotes = useRead(readPairNotes, `${JSON.stringify(values.pairs)}:${round}`, true, errorText(PAIRS_UNCHECKED));
  const scheduleNotes = useRead(readScheduleNotes, `${ids.join("\n")}:${round}`, ids.length > 0, errorText(SCHEDULE_LIST_UNREAD));
  const lists = useRead(readLists, `${round}`, true, errorText(LISTS_UNREAD));
  const refresh = useCallback(() => setRound((r) => r + 1), []);
  return useMemo(() => ({ listener, pairNotes, scheduleNotes, lists, refresh }), [listener, pairNotes, scheduleNotes, lists, refresh]);
}
