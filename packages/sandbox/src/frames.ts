/**
 * Lets many TCP connections share one byte stream.
 * Frame layout: connection id (4 bytes), type (1 byte), length (4 bytes), data.
 */
export const OPEN = 0;
export const DATA = 1;
export const CLOSE = 2;

const HEADER = 9;
const MAX_LENGTH = 16 * 1024 * 1024;

export function encodeFrame(id: number, type: number, data: Buffer = Buffer.alloc(0)): Buffer {
  const header = Buffer.alloc(HEADER);
  header.writeUInt32BE(id, 0);
  header.writeUInt8(type, 4);
  header.writeUInt32BE(data.length, 5);
  return Buffer.concat([header, data]);
}

/** Returns a function that accepts chunks of any size and reports each complete frame. */
export function createFrameReader(onFrame: (id: number, type: number, data: Buffer) => void) {
  let pending: Buffer = Buffer.alloc(0);
  return (chunk: Buffer) => {
    pending = pending.length > 0 ? Buffer.concat([pending, chunk]) : chunk;
    while (pending.length >= HEADER) {
      const length = pending.readUInt32BE(5);
      if (length > MAX_LENGTH) throw new Error("Tunnel frame is too large");
      if (pending.length < HEADER + length) return;
      const data = pending.subarray(HEADER, HEADER + length);
      onFrame(pending.readUInt32BE(0), pending.readUInt8(4), data);
      pending = pending.subarray(HEADER + length);
    }
  };
}
