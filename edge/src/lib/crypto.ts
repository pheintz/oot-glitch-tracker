/** Small Web Crypto helpers: HMAC, constant-time compare, Ed25519 verify. */

const enc = new TextEncoder();

export function toHex(buf: ArrayBuffer | Uint8Array): string {
  const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  return [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export function fromHex(hex: string): Uint8Array | null {
  if (hex.length % 2 !== 0 || !/^[0-9a-fA-F]*$/.test(hex)) return null;
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}

export async function hmacHex(
  hash: "SHA-1" | "SHA-256",
  key: string,
  data: string | ArrayBuffer | Uint8Array,
): Promise<string> {
  const k = await crypto.subtle.importKey("raw", enc.encode(key), { name: "HMAC", hash }, false, [
    "sign",
  ]);
  const bytes = typeof data === "string" ? enc.encode(data) : data;
  return toHex(await crypto.subtle.sign("HMAC", k, bytes));
}

/** Constant-time string comparison (for signatures and tokens). */
export function safeEqual(a: string, b: string): boolean {
  const x = enc.encode(a);
  const y = enc.encode(b);
  let diff = x.length ^ y.length;
  for (let i = 0; i < Math.max(x.length, y.length); i++) diff |= (x[i] ?? 0) ^ (y[i] ?? 0);
  return diff === 0;
}

/**
 * Per-purpose secret derived from one seed, e.g. a WebSub secret per YouTube channel
 * (docs/design.md: "per-subscription HMAC secrets derive from it").
 */
export function deriveSecret(seed: string, label: string): Promise<string> {
  return hmacHex("SHA-256", seed, label);
}

/** Verify an Ed25519 signature (Discord interactions). Inputs are hex as Discord sends them. */
export async function verifyEd25519(
  publicKeyHex: string,
  signatureHex: string,
  message: Uint8Array,
): Promise<boolean> {
  const key = fromHex(publicKeyHex);
  const sig = fromHex(signatureHex);
  if (!key || !sig || key.length !== 32 || sig.length !== 64) return false;
  try {
    const k = await crypto.subtle.importKey("raw", key, { name: "Ed25519" }, false, ["verify"]);
    return await crypto.subtle.verify({ name: "Ed25519" }, k, sig, message);
  } catch {
    return false;
  }
}
