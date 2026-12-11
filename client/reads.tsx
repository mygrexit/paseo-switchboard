import { useCallback, useEffect, useMemo, useState } from "react";
import type { z } from "zod";
import { useRpc } from "@getpaseo/plugin/client";
import {
  listenerStatusRpc,
  listsRpc,
  pairNotesRpc,
  schedulesRpc,
  threadsRpc,
  tokenStatusRpc,
  type Lists,
  type PairNotes,
  type ThreadRow,
} from "../shared/rpc";
import type { Settings } from "../shared/settings";
import { LISTENER_UNREAD } from "./draft";

export type ListenerStatusResult = z.output<typeof listenerStatusRpc.output>;
export type ScheduleList = z.output<typeof schedulesRpc.output>;
export type TokenStatus = z.output<typeof tokenStatusRpc.output>;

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
  /** Paseo's schedule list (GLOSSARY "Schedule list"); read again when the enabled schedule IDs change. */
  schedules: Read<ScheduleList>;
  /** Paseo's projects and providers; read again on refresh only. */
  lists: Read<Lists>;
  /** Whether a service token is stored; only while messages between projects are on. */
  token: Read<TokenStatus>;
  /** The threads of the threads screen; only while messages between projects are on. */
  threads: Read<ThreadRow[]>;
  refresh(): void;
}

/** The reads a tab needs; the others stay "reading" and are never shown there. */
export type ReadName = Exclude<keyof Reads, "refresh">;

const LISTS_UNREAD = "Paseo's projects and providers could not be read";
const PAIRS_UNCHECKED = "The pair rules could not be checked";
const SCHEDULES_UNREAD = "The schedules could not be read";
const TOKEN_UNREAD = "The token status could not be read";
const THREADS_UNREAD = "The threads could not be read.";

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

/** The enabled schedule IDs that are not blank; the schedule list is read again when they change. */
const enabledIds = (values: Settings) => values.schedules.map((s) => s.scheduleId).filter((id) => id.trim() !== "");

/** The page's status reads named in `needed`, for the saved `values` at `revision`; used once, by the page. */
export function useReads(values: Settings, revision: string, needed: ReadonlySet<ReadName>): Reads {
  const [round, setRound] = useState(0);
  const fetchListener = useRpc(listenerStatusRpc);
  const fetchPairNotes = useRpc(pairNotesRpc);
  const fetchSchedules = useRpc(schedulesRpc);
  const fetchLists = useRpc(listsRpc);
  const fetchToken = useRpc(tokenStatusRpc);
  const fetchThreads = useRpc(threadsRpc);
  const readListener = useCallback(() => fetchListener({}), [fetchListener]);
  const readPairNotes = useCallback(() => fetchPairNotes({}).then((r) => r.rules), [fetchPairNotes]);
  const readSchedules = useCallback(() => fetchSchedules({}), [fetchSchedules]);
  const readLists = useCallback(() => fetchLists({}), [fetchLists]);
  const readToken = useCallback(() => fetchToken({}), [fetchToken]);
  const readThreads = useCallback(() => fetchThreads({}).then((r) => r.threads), [fetchThreads]);

  const ids = enabledIds(values);
  const on = values.stage2Enabled;
  const listener = useRead(readListener, `${revision}:${round}`, needed.has("listener"), () => LISTENER_UNREAD);
  const pairNotes = useRead(readPairNotes, `${JSON.stringify(values.pairs)}:${round}`, needed.has("pairNotes"), errorText(PAIRS_UNCHECKED));
  const schedules = useRead(readSchedules, `${ids.join("\n")}:${round}`, needed.has("schedules"), errorText(SCHEDULES_UNREAD));
  const lists = useRead(readLists, `${round}`, needed.has("lists"), errorText(LISTS_UNREAD));
  const token = useRead(readToken, `${round}`, needed.has("token") && on, errorText(TOKEN_UNREAD));
  const threads = useRead(readThreads, `${round}`, needed.has("threads") && on, () => THREADS_UNREAD);
  const refresh = useCallback(() => setRound((r) => r + 1), []);
  return useMemo(
    () => ({ listener, pairNotes, schedules, lists, token, threads, refresh }),
    [listener, pairNotes, schedules, lists, token, threads, refresh],
  );
}
