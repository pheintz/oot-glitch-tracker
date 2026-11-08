/** Crockford base32, as used by ULID (no I, L, O, U). */
const ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

/** Content IDs (gl_, ev_) plus the edge's working-state IDs (raw items, decisions, drafts, ...). */
export const ID_PREFIXES = ["gl", "ev", "ri", "fd", "dr", "au"] as const;
export type IdPrefix = (typeof ID_PREFIXES)[number];

/** Web Crypto, so this runs unchanged in Node and in Cloudflare Workers. */
const randomBytes = (n: number) => crypto.getRandomValues(new Uint8Array(n));

/** 26-char ULID: 10 chars of millisecond time + 16 chars (80 bits) of randomness. */
export function ulid(now: number = Date.now(), random: Uint8Array = randomBytes(10)): string {
  if (!Number.isSafeInteger(now) || now < 0 || now > 2 ** 48 - 1) {
    throw new RangeError(`ULID time out of range: ${now}`);
  }
  if (random.length !== 10) throw new RangeError("ULID randomness must be 10 bytes");

  let time = "";
  let t = now;
  for (let i = 0; i < 10; i++) {
    time = ALPHABET.charAt(t % 32) + time;
    t = Math.floor(t / 32);
  }

  let bits = 0n;
  for (const byte of random) bits = (bits << 8n) | BigInt(byte);
  let rand = "";
  for (let i = 0; i < 16; i++) {
    rand = ALPHABET.charAt(Number(bits & 31n)) + rand;
    bits >>= 5n;
  }
  return time + rand;
}

export function newId(prefix: IdPrefix, now?: number): string {
  return `${prefix}_${ulid(now)}`;
}
