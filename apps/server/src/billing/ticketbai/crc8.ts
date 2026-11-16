// CRC-8 as TicketBAI defines it (Annex V §4, the same text in all three provinces): poly x^8+x^2+x+1
// (0x07), init 0, no reflection, no final xor, over the UTF-8 bytes, written as 3 decimal digits.
export function crc8(s: string): string {
  let c = 0;
  for (const byte of new TextEncoder().encode(s)) {
    c ^= byte;
    for (let i = 0; i < 8; i++) c = c & 0x80 ? ((c << 1) ^ 0x07) & 0xff : (c << 1) & 0xff;
  }
  return String(c).padStart(3, "0");
}
