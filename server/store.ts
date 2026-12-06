// The plugin's private folder, `$PASEO_HOME/plugin-data/switchboard` (Paseo has no data-folder
// API). It holds the badge secret, the installation ID and the SHA-256 hash of the service token,
// nothing else; stage 3 keeps nothing here (ticket #115), and the files earlier versions kept for it
// (`agent-schedules.json`, `pending-cleanups.json`) are neither read nor deleted. The folder is 0700
// and every file 0600, written through a temporary file and a rename. A symlinked folder or file, or
// one of another user, is refused rather than used.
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
import { storeText } from "./texts";

const SECRET_FILE = "secret";
const INSTALLATION_FILE = "installation-id";
const TOKEN_HASH_FILE = "token-sha256";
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
  return {
    secret,
    installationId,
    tokenHash: () => tokenHash,
    setTokenHash(hash) {
      ensurePrivateDir(dir, uid);
      writePrivate(tokenPath, hash.toString("hex"));
      tokenHash = Buffer.from(hash);
    },
  };
}
