import { crc32 } from "node:zlib";
/** Minimal stored ZIP so hostile names can be written exactly as an attacker would. */
export function zip(entries: { name: string; data: Buffer; attr?: number; size?: number }[]) {
  const local: Buffer[] = [], central: Buffer[] = []; let at = 0;
  for (const e of entries) { const n = Buffer.from(e.name), c = crc32(e.data), h = Buffer.alloc(30); h.writeUInt32LE(0x04034b50); h.writeUInt16LE(20, 4); h.writeUInt32LE(c, 14); h.writeUInt32LE(e.data.length, 18); h.writeUInt32LE(e.size ?? e.data.length, 22); h.writeUInt16LE(n.length, 26);
    const d = Buffer.alloc(46); d.writeUInt32LE(0x02014b50); d.writeUInt16LE(0x0314, 4); d.writeUInt16LE(20, 6); if (e.size) { h.writeUInt16LE(8, 8); d.writeUInt16LE(8, 10); } d.writeUInt32LE(c, 16); d.writeUInt32LE(e.data.length, 20); d.writeUInt32LE(e.size ?? e.data.length, 24); d.writeUInt16LE(n.length, 28); d.writeUInt32LE(((e.attr ?? 0o100644) << 16) >>> 0, 38); d.writeUInt32LE(at, 42); local.push(h, n, e.data); central.push(d, n); at += 30 + n.length + e.data.length; }
  const cd = Buffer.concat(central), end = Buffer.alloc(22); end.writeUInt32LE(0x06054b50); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10); end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(at, 16); return Buffer.concat([...local, cd, end]);
}
