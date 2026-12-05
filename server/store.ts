// The plugin's private folder, `$PASEO_HOME/plugin-data/switchboard` (Paseo has no data-folder
// API). It holds the badge secret, the installation ID, the SHA-256 hash of the service token and
// the list of agent schedules (stage 3), nothing else. The folder is 0700 and every file 0600,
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

const SECRET_FILE = "secret";
const INSTALLATION_FILE = "installation-id";
const TOKEN_HASH_FILE = "token-sha256";
const AGENT_SCHEDULES_FILE = "agent-schedules.json";
/** The most agent schedules recorded at once; far above what the per-project caps allow. */
const AGENT_SCHEDULES_LIMIT = 10_000;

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
  /** Records one more agent schedule; throws when the list cannot be written, and then records nothing. */
  addAgentSchedule(entry: AgentScheduleEntry): void;
  /**
   * Removes the agent schedules with these IDs, keeping every other entry, also one recorded since the
   * caller read the list. Throws when the list cannot be written, and then removes nothing.
   */
  removeAgentSchedules(ids: ReadonlySet<string>): void;
}

/** Thrown for any folder or file the plugin refuses; the message names no secret. */
export class StoreRefused extends Error {}

/** Makes sure `dir` is a real folder of `uid` that only its owner can open. */
function ensurePrivateDir(dir: string, uid: number | undefined): void {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const st = lstatSync(dir);
  if (st.isSymbolicLink() || !st.isDirectory()) throw new StoreRefused(`${dir} is a symlink or not a folder`);
  if (uid !== undefined && st.uid !== uid) throw new StoreRefused(`${dir} belongs to another user (uid ${st.uid})`);
  if ((st.mode & 0o777) !== 0o700) chmodSync(dir, 0o700);
}

/** Reads a file of `uid`, refusing a symlink; null when it does not exist. Narrows its mode to 0600. */
function readPrivate(path: string, uid: number | undefined): string | null {
  let fd: number;
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    if ((error as NodeJS.ErrnoException).code === "ELOOP") throw new StoreRefused(`${path} is a symlink`);
    throw error;
  }
  try {
    const st = fstatSync(fd);
    if (!st.isFile()) throw new StoreRefused(`${path} is not a file`);
    if (uid !== undefined && st.uid !== uid) throw new StoreRefused(`${path} belongs to another user (uid ${st.uid})`);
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
  if (!valid.test(existing)) throw new StoreRefused(`${path} is malformed`);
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
  if (storedHash !== null && !HEX_32.test(storedHash)) throw new StoreRefused(`${tokenPath} is malformed`);
  let tokenHash = storedHash === null ? null : Buffer.from(storedHash, "hex");
  const schedulesPath = join(dir, AGENT_SCHEDULES_FILE);
  let schedules = parseAgentSchedules(schedulesPath, readPrivate(schedulesPath, uid));
  return {
    secret,
    installationId,
    tokenHash: () => tokenHash,
    setTokenHash(hash) {
      ensurePrivateDir(dir, uid);
      writePrivate(tokenPath, hash.toString("hex"));
      tokenHash = Buffer.from(hash);
    },
    agentSchedules: () => schedules,
    addAgentSchedule(entry) {
      if (!validEntry(entry) || schedules.length >= AGENT_SCHEDULES_LIMIT) throw new StoreRefused("the agent schedule cannot be recorded");
      const next = Object.freeze([...schedules, Object.freeze({ ...entry })]);
      ensurePrivateDir(dir, uid);
      writePrivate(schedulesPath, `${JSON.stringify(next, null, 2)}\n`);
      // Only what is on disk counts as recorded.
      schedules = next;
    },
    removeAgentSchedules(ids) {
      const next = Object.freeze(schedules.filter((entry) => !ids.has(entry.id)));
      if (next.length === schedules.length) return;
      ensurePrivateDir(dir, uid);
      writePrivate(schedulesPath, `${JSON.stringify(next, null, 2)}\n`);
      schedules = next;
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

/** The recorded agent schedules; none before the first was recorded. A malformed list is refused, not overwritten. */
function parseAgentSchedules(path: string, content: string | null): readonly AgentScheduleEntry[] {
  if (content === null) return Object.freeze([]);
  let value: unknown;
  try {
    value = JSON.parse(content);
  } catch {
    throw new StoreRefused(`${path} is malformed`);
  }
  if (!Array.isArray(value) || value.length > AGENT_SCHEDULES_LIMIT || !value.every(validEntry)) {
    throw new StoreRefused(`${path} is malformed`);
  }
  return Object.freeze(value.map((entry: AgentScheduleEntry) => Object.freeze({ ...entry })));
}
