// The thread record: kept in the metadata of the agent a message started (key `switchboard/thread`),
// not in a store of the plugin. Its MAC is HMAC-SHA256 with the badge secret over all other fields
// and the ID of the agent that holds it, so a record edited by anyone but the plugin, or copied to
// another agent, no longer verifies. The holder is not stored: it is the agent the record sits on.
import { createHmac } from "node:crypto";

/** The metadata key the record is kept under. */
export const THREAD_KEY = "switchboard/thread";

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
