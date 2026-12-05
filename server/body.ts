// Reading a request body with a cap (spec #1 "Stage 2: listener", body cap; endpoint check 2). A
// declared length over the cap is refused before a byte is read; an undeclared or understated one
// stops being read as soon as the running count passes the cap.
import type { IncomingMessage } from "node:http";
import { requestError } from "./texts";

/** The body cap: 16 KB. */
export const BODY_CAP = 16 * 1024;

/** The longest text in a body: a message's or a reply's text and a schedule's prompt, 4096 UTF-8 bytes each. */
export const TEXT_CAP = 4096;

export type Body = { kind: "read"; bytes: Buffer } | { kind: "too-large" };

/** Reads the whole body up to `cap` bytes. Rejects when the client goes away before the end. */
export function readBody(req: IncomingMessage, cap: number = BODY_CAP): Promise<Body> {
  const declared = req.headers["content-length"];
  if (declared !== undefined && !(Number(declared) <= cap)) return Promise.resolve({ kind: "too-large" });
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    const stop = () => {
      req.off("data", onData);
      req.off("end", onEnd);
      req.off("error", onFail);
      req.off("close", onClose);
    };
    function onData(chunk: Buffer) {
      size += chunk.length;
      if (size > cap) {
        stop();
        req.pause();
        resolve({ kind: "too-large" });
        return;
      }
      chunks.push(chunk);
    }
    function onEnd() {
      stop();
      resolve({ kind: "read", bytes: Buffer.concat(chunks) });
    }
    function onFail(error: Error) {
      stop();
      reject(error);
    }
    function onClose() {
      stop();
      reject(requestError.clientClosed());
    }
    req.on("data", onData);
    req.on("end", onEnd);
    req.on("error", onFail);
    req.on("close", onClose);
  });
}
