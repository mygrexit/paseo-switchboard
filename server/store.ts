// The plugin's private folder, `$PASEO_HOME/plugin-data/switchboard` (Paseo has no data-folder
// API). It holds the badge secret, the installation ID, the SHA-256 hash of the service token and
// the list of agent schedules and the pending clean-ups (stage 3), nothing else. The folder is 0700 and every file 0600,
// written through a temporary file and a rename. A symlinked folder or file, or one of another
// user, is refused rather than used.
//
// Everything here is synchronous: the folder is opened once when the plugin starts, so that the
// `agent.open.before` hook can compute badges without waiting for anything.
import { randomBytes, randomUUID } from "node:crypto";
import {
  closeSync,
  constants,
  fchmodSync,
  fstatSync,
  fsyncSync,
  lstatSync,
  chmodSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  writeSync,
} from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { SCHEDULE_MARK, storeText } from "./texts";

const SECRET_FILE = "secret";
const INSTALLATION_FILE = "installation-id";
const TOKEN_HASH_FILE = "token-sha256";
const AGENT_SCHEDULES_FILE = "agent-schedules.json";
const PENDING_CLEAN_UPS_FILE = "pending-cleanups.json";
/** The most entries of one list kept at once; far above what the per-project caps allow. */
const LIST_LIMIT = 10_000;

/** A Paseo schedule ID as the plugin records and passes it: no path or option characters. */
export const SCHEDULE_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;

/** One schedule an agent created through stage 3, as recorded when it was created. */
export interface AgentScheduleEntry {
  id: string;
  /** The project it was created for: the creating agent's placement. */
  projectId: string;
  /** The agent that created it. */
  createdBy: string;
  /** ISO time of creation, on the plugin's clock. */
  created: string;
  /** ISO time of expiry, on the plugin's clock; Paseo's own is a few seconds later. */
  expiresAt: string;
}

/**
 * A create call Paseo may have made a schedule for that the plugin has not recorded: written before
 * the call, removed once the schedule is recorded. What is needed to recognise that schedule, and
 * until when to look for it. Never the prompt, only its MAC.
 */
export interface PendingCleanUp {
  /** Random, to remove exactly this entry. */
  id: string;
  /** The sending project; the entry counts toward its cap. */
  projectId: string;
  /**
   * The random value only this create carried, at the end of the schedule's name. An entry of a
   * version before the mark has none: it is never matched for deletion and counts until it is dropped.
   */
  mark?: string;
  /** The schedule's name as passed, with the "Switchboard: " prefix and the mark. */
  name: string;
  cron: string;
  timeZone: string | null;
  /** `provider/model` as passed. */
  provider: string;
  mode: string;
  /** The working directory passed: the project's root. */
  root: string;
  /** HMAC-SHA256, with the badge secret, of the prompt as Paseo stores it (trimmed at both ends), hex. */
  promptMac: string;
  /** ISO time the request began, on the plugin's clock; the schedule was created no earlier. */
  from: string;
  /** ISO time after which a list read that shows no schedule with the mark clears the entry. */
  dueAt: string;
  /** ISO time the schedule would expire; with the cap's minute of grace after it, the entry is dropped. */
  expiresAt: string;
}
const HEX_32 = /^[0-9a-f]{64}$/;
const INSTALLATION_ID = /^[0-9a-f-]{36}$/;

/** Paseo's home: `PASEO_HOME`, else `~/.paseo`, with `~` expanded, as Paseo resolves it. */
export function paseoHome(env: NodeJS.ProcessEnv): string {
  // An empty PASEO_HOME counts as unset, so the folder never lands in the working directory.
  const raw = env.PASEO_HOME || "~/.paseo";
  if (raw === "~") return homedir();
  return resolve(raw.startsWith("~/") ? join(homedir(), raw.slice(2)) : raw);
}

export function privateDir(env: NodeJS.ProcessEnv): string {
  return join(paseoHome(env), "plugin-data", "switchboard");
}

export interface PrivateStore {
  /** 32 random bytes; the key for badges and thread records. Never logged. */
  readonly secret: Buffer;
  readonly installationId: string;
  /** The stored SHA-256 of the service token, or null when none is set. */
  tokenHash(): Buffer | null;
  /** Stores the hash of a new service token, replacing the old one. */
  setTokenHash(hash: Buffer): void;
  /** The recorded agent schedules, oldest first. */
  agentSchedules(): readonly AgentScheduleEntry[];
  /**
   * Records one more agent schedule. Throws when the list cannot be written; the entry is then kept in
   * memory only, until the plugin stops. Throws without recording an entry that is malformed or over
   * the list's limit.
   */
  addAgentSchedule(entry: AgentScheduleEntry): void;
  /**
   * Removes the agent schedules with these IDs, keeping every other entry, also one recorded since the
   * caller read the list. Throws when the list cannot be written; they are then removed in memory only.
   */
  removeAgentSchedules(ids: ReadonlySet<string>): void;
  /** The pending clean-ups, oldest first. */
  pendingCleanUps(): readonly PendingCleanUp[];
  /** Keeps one more pending clean-up, as `addAgentSchedule`. */
  addPendingCleanUp(entry: PendingCleanUp): void;
  /** Removes the pending clean-ups with these IDs, as `removeAgentSchedules`. */
  removePendingCleanUps(ids: ReadonlySet<string>): void;
}

/** Thrown for any folder or file the plugin refuses; the message names no secret. */
export class StoreRefused extends Error {}

/** Makes sure `dir` is a real folder of `uid` that only its owner can open. */
function ensurePrivateDir(dir: string, uid: number | undefined): void {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const st = lstatSync(dir);
  if (st.isSymbolicLink() || !st.isDirectory()) throw new StoreRefused(storeText.notAFolder(dir));
  if (uid !== undefined && st.uid !== uid) throw new StoreRefused(storeText.otherUser(dir, st.uid));
  if ((st.mode & 0o777) !== 0o700) chmodSync(dir, 0o700);
}

/** Reads a file of `uid`, refusing a symlink; null when it does not exist. Narrows its mode to 0600. */
function readPrivate(path: string, uid: number | undefined): string | null {
  let fd: number;
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    if ((error as NodeJS.ErrnoException).code === "ELOOP") throw new StoreRefused(storeText.symlink(path));
    throw error;
  }
  try {
    const st = fstatSync(fd);
    if (!st.isFile()) throw new StoreRefused(storeText.notAFile(path));
    if (uid !== undefined && st.uid !== uid) throw new StoreRefused(storeText.otherUser(path, st.uid));
    if ((st.mode & 0o777) !== 0o600) fchmodSync(fd, 0o600);
    return readFileSync(fd, "utf8");
  } finally {
    closeSync(fd);
  }
}

/** Writes through a 0600 temporary file next to `path` and a rename: readers see old or new, never half. */
function writePrivate(path: string, content: string): void {
  const temp = join(dirname(path), `.${basename(path)}.${randomBytes(6).toString("hex")}.tmp`);
  const fd = openSync(temp, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
  try {
    fchmodSync(fd, 0o600);
    writeSync(fd, content);
    fsyncSync(fd);
  } catch (error) {
    closeSync(fd);
    rmSync(temp, { force: true });
    throw error;
  }
  closeSync(fd);
  try {
    renameSync(temp, path);
  } catch (error) {
    rmSync(temp, { force: true });
    throw error;
  }
}

/** Reads a value, or creates and stores it when the file does not exist. A malformed value is refused. */
function readOrCreate(path: string, uid: number | undefined, valid: RegExp, create: () => string): string {
  const existing = readPrivate(path, uid);
  if (existing === null) {
    const value = create();
    writePrivate(path, value);
    return value;
  }
  if (!valid.test(existing)) throw new StoreRefused(storeText.malformed(path));
  return existing;
}

/**
 * Opens the private folder, creating it and its secret and installation ID on first start. Throws
 * `StoreRefused` (or a file-system error) when the folder cannot be used safely.
 */
export function openPrivateStore(dir: string, uid: number | undefined): PrivateStore {
  ensurePrivateDir(dir, uid);
  const secret = Buffer.from(readOrCreate(join(dir, SECRET_FILE), uid, HEX_32, () => randomBytes(32).toString("hex")), "hex");
  const installationId = readOrCreate(join(dir, INSTALLATION_FILE), uid, INSTALLATION_ID, () => randomUUID());
  const tokenPath = join(dir, TOKEN_HASH_FILE);
  const storedHash = readPrivate(tokenPath, uid);
  if (storedHash !== null && !HEX_32.test(storedHash)) throw new StoreRefused(storeText.malformed(tokenPath));
  let tokenHash = storedHash === null ? null : Buffer.from(storedHash, "hex");
  const schedules = openList(dir, uid, AGENT_SCHEDULES_FILE, validEntry);
  const cleanUps = openList(dir, uid, PENDING_CLEAN_UPS_FILE, validCleanUp);
  return {
    secret,
    installationId,
    tokenHash: () => tokenHash,
    setTokenHash(hash) {
      ensurePrivateDir(dir, uid);
      writePrivate(tokenPath, hash.toString("hex"));
      tokenHash = Buffer.from(hash);
    },
    agentSchedules: schedules.all,
    addAgentSchedule: schedules.add,
    removeAgentSchedules: schedules.remove,
    pendingCleanUps: cleanUps.all,
    addPendingCleanUp: cleanUps.add,
    removePendingCleanUps: cleanUps.remove,
  };
}

/**
 * One list file of entries with an `id`. A malformed file is refused, not overwritten. The list in
 * memory follows every add and remove, also when the file cannot be written: an entry stands for a
 * schedule Paseo may hold, so a failed write must never make the plugin forget one it added or keep
 * one it is done with. The file then lags behind until the next write succeeds, and the call throws.
 */
function openList<T extends { id: string }>(dir: string, uid: number | undefined, file: string, valid: (value: unknown) => value is T) {
  const path = join(dir, file);
  let entries = parseList(path, readPrivate(path, uid), valid);
  const write = (next: readonly T[]) => {
    entries = next;
    ensurePrivateDir(dir, uid);
    writePrivate(path, `${JSON.stringify(next, null, 2)}\n`);
  };
  return {
    all: (): readonly T[] => entries,
    add(entry: T): void {
      if (!valid(entry) || entries.length >= LIST_LIMIT) throw new StoreRefused(storeText.notRecordable);
      write(Object.freeze([...entries, Object.freeze({ ...entry })]));
    },
    remove(ids: ReadonlySet<string>): void {
      const next = Object.freeze(entries.filter((entry) => !ids.has(entry.id)));
      if (next.length !== entries.length) write(next);
    },
  };
}

const ENTRY_KEYS = ["created", "createdBy", "expiresAt", "id", "projectId"];

function validEntry(value: unknown): value is AgentScheduleEntry {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const entry = value as Record<string, unknown>;
  if (Object.keys(entry).sort().join() !== ENTRY_KEYS.join()) return false;
  if (!ENTRY_KEYS.every((key) => typeof entry[key] === "string" && entry[key] !== "" && (entry[key] as string).length <= 200)) return false;
  return (
    SCHEDULE_ID.test(entry.id as string) &&
    !Number.isNaN(Date.parse(entry.created as string)) &&
    !Number.isNaN(Date.parse(entry.expiresAt as string))
  );
}

const CLEAN_UP_KEYS = ["cron", "dueAt", "expiresAt", "from", "id", "mode", "name", "projectId", "promptMac", "provider", "root", "timeZone"];
const CLEAN_UP_ID = /^[0-9a-f]{16}$/;

function validCleanUp(value: unknown): value is PendingCleanUp {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  // The mark is the one optional key: an entry written before there was one has none.
  const { mark, ...entry } = value as Record<string, unknown>;
  if ("mark" in value && (typeof mark !== "string" || !SCHEDULE_MARK.test(mark))) return false;
  if (Object.keys(entry).sort().join() !== CLEAN_UP_KEYS.join()) return false;
  const text = (key: string) => typeof entry[key] === "string" && entry[key] !== "" && (entry[key] as string).length <= 4096;
  return (
    CLEAN_UP_KEYS.every((key) => text(key) || (key === "timeZone" && entry[key] === null)) &&
    CLEAN_UP_ID.test(entry.id as string) &&
    HEX_32.test(entry.promptMac as string) &&
    ["from", "dueAt", "expiresAt"].every((key) => !Number.isNaN(Date.parse(entry[key] as string)))
  );
}

/** The entries of a list file; none before the first was written. A malformed list is refused, not overwritten. */
function parseList<T>(path: string, content: string | null, valid: (value: unknown) => value is T): readonly T[] {
  if (content === null) return Object.freeze([]);
  let value: unknown;
  try {
    value = JSON.parse(content);
  } catch {
    throw new StoreRefused(storeText.malformed(path));
  }
  if (!Array.isArray(value) || value.length > LIST_LIMIT || !value.every(valid)) {
    throw new StoreRefused(storeText.malformed(path));
  }
  return Object.freeze(value.map((entry: T) => Object.freeze({ ...entry })));
}
