/** Time-based one-time codes (RFC 6238, SHA-1, 6 digits, 30 s), as read by the usual authenticator apps. */
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

const B32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
export const newSecret = () => [...randomBytes(32)].map((b) => B32[b & 31]).join("");
const decode = (s: string) => Buffer.from([...s].map((c) => B32.indexOf(c).toString(2).padStart(5, "0")).join("").match(/.{8}/g)!.map((b) => parseInt(b, 2)));
export function codeAt(secret: string, time = Date.now()) {
  const counter = Buffer.alloc(8); counter.writeBigUInt64BE(BigInt(Math.floor(time / 30_000)));
  const h = createHmac("sha1", decode(secret)).update(counter).digest(), at = h[h.length - 1] & 15;
  return String((h.readUInt32BE(at) & 0x7fffffff) % 1_000_000).padStart(6, "0");
}
/** Accepts the step before and after, for phones whose clock is a little off. */
export const validCode = (secret: string, code: string, time = Date.now()) => /^\d{6}$/.test(code) && [-1, 0, 1].some((d) => timingSafeEqual(Buffer.from(codeAt(secret, time + d * 30_000)), Buffer.from(code)));
