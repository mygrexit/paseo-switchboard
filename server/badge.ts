// Badges and the service token: computing and comparing them. Every comparison is constant-time
// over SHA-256 digests, so values of any length compare without an exception and without
// revealing where they differ.
import { createHash, createHmac, timingSafeEqual } from "node:crypto";

/** The environment variable that carries an agent's badge. */
export const BADGE_VARIABLE = "SWITCHBOARD_BADGE";

export interface BadgeKey {
  readonly secret: Buffer;
}

/**
 * `HMAC-SHA256(secret, JSON.stringify(["badge", agentId]))`, hex. Synchronous. The tag `"badge"` keeps
 * badges apart from the other signatures made with the secret.
 */
export function badgeFor(key: BadgeKey, agentId: string): string {
  return createHmac("sha256", key.secret).update(JSON.stringify(["badge", agentId]), "utf8").digest("hex");
}

export function sha256(text: string): Buffer {
  return createHash("sha256").update(text, "utf8").digest();
}

/** Whether `presented` is `expected`, compared in constant time. */
function sameText(presented: string, expected: string): boolean {
  return timingSafeEqual(sha256(presented), sha256(expected));
}

/** Whether `presented` is the badge of `agentId`. */
export function badgeMatches(key: BadgeKey, agentId: string, presented: string): boolean {
  return sameText(presented, badgeFor(key, agentId));
}

/** Whether the presented token hashes to the stored hash. False when no hash is stored. */
export function tokenMatches(storedHash: Buffer | null, presented: string): boolean {
  if (storedHash === null || storedHash.length !== 32) return false;
  return timingSafeEqual(sha256(presented), storedHash);
}
