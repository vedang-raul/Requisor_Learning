// MPEG-2 TS packets for the smoke run's segment checks (plan task 1.13, step 6). The PAT section
// is the one ffmpeg writes at the start of a segment: one program, its PMT on PID 0x1000. Its
// CRC, 2AB104B2, was checked with a separate CRC-32/MPEG-2 implementation against that CRC's
// standard check value, so these tests do not lean on the code's own CRC.

export const PACKET = 188;

/** The PAT section, CRC included: table 0, one program. */
export const PAT_SECTION = "00b00d0001c100000001f0002ab104b2";

/** One packet from its first bytes, stuffed with 0xff to 188 bytes. */
export function packetOf(hex: string): Buffer {
  const packet = Buffer.alloc(PACKET, 0xff);
  Buffer.from(hex, "hex").copy(packet);
  return packet;
}

/** A PAT packet: PID 0, the start of a table, payload only, pointer field 0. */
export const patPacket = (): Buffer => packetOf(`4740001000${PAT_SECTION}`);

/** A segment's packets: `first`, a PAT unless given, then packets that start with the sync byte. */
export function tsPackets(packets = 8, first: Uint8Array = patPacket()): Buffer {
  const bytes = Buffer.alloc(packets * PACKET, 0x11);
  for (let offset = 0; offset < bytes.length; offset += PACKET) bytes[offset] = 0x47;
  Buffer.from(first).copy(bytes, 0);
  return bytes;
}
