// The thread record: kept in the metadata of the agent a message started (key `switchboard/thread`),
// not in a store of the plugin. Its MAC is HMAC-SHA256 with the badge secret over all other fields
// and the ID of the agent that holds it, so a record edited by anyone but the plugin, or copied to
// another agent, no longer verifies. The holder is not stored: it is the agent the record sits on.
import { createHmac, timingSafeEqual } from "node:crypto";

/** The metadata key the record is kept under. */
export const THREAD_KEY = "switchboard/thread";

/** The most replies a thread takes. */
export const REPLY_LIMIT = 5;

/** How long a thread takes replies: 7 days from the message. */
export const THREAD_LIFETIME_MS = 7 * 24 * 60 * 60 * 1000;

export interface ThreadFields {
  v: 1;
  /** The agent that sent the message; replies go there. */
  fromAgent: string;
  /** Paseo project IDs. */
  fromProject: string;
  toProject: string;
  /** ISO time. */
  created: string;
  /** Replies accepted so far, 0..5. */
  replies: number;
}

export type ThreadRecord = ThreadFields & { mac: string };

/** HMAC-SHA256(secret, JSON of [v, holder, fromAgent, fromProject, toProject, created, replies]), hex. */
function macOf(secret: Buffer, holder: string, f: ThreadFields): string {
  const input = JSON.stringify([f.v, holder, f.fromAgent, f.fromProject, f.toProject, f.created, f.replies]);
  return createHmac("sha256", secret).update(input, "utf8").digest("hex");
}

/** The record for the agent `holder`, with its MAC, its keys in the spec's order. */
export function sealThread(secret: Buffer, holder: string, fields: ThreadFields): ThreadRecord {
  const { v, fromAgent, fromProject, toProject, created, replies } = fields;
  const plain: ThreadFields = { v, fromAgent, fromProject, toProject, created, replies };
  return { ...plain, mac: macOf(secret, holder, plain) };
}

const isText = (value: unknown): value is string => typeof value === "string" && value !== "";

/**
 * The record `value` if it is a thread record the plugin sealed for the agent `holder`, else null:
 * the spec's fields with their types, `replies` a whole number from 0 to 5, and a MAC that verifies
 * (constant-time). A record edited, or copied from another agent, is null.
 */
export function verifyThread(secret: Buffer, holder: string, value: unknown): ThreadRecord | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const r = value as Record<string, unknown>;
  if (r.v !== 1 || !isText(r.fromAgent) || !isText(r.fromProject) || !isText(r.toProject) || !isText(r.created)) return null;
  if (typeof r.replies !== "number" || !Number.isInteger(r.replies) || r.replies < 0 || r.replies > REPLY_LIMIT) return null;
  if (typeof r.mac !== "string" || !/^[0-9a-f]{64}$/.test(r.mac)) return null;
  const fields: ThreadFields = { v: 1, fromAgent: r.fromAgent, fromProject: r.fromProject, toProject: r.toProject, created: r.created, replies: r.replies };
  const expected = Buffer.from(macOf(secret, holder, fields), "hex");
  if (!timingSafeEqual(expected, Buffer.from(r.mac, "hex"))) return null;
  return { ...fields, mac: r.mac };
}
