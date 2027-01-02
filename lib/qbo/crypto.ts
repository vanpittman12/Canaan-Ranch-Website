/**
 * AES-GCM for the rotating QuickBooks refresh token (and cached access token).
 * Key comes from Worker secret QBO_TOKEN_ENCRYPTION_KEY: 32 raw bytes, base64
 * or base64url. Never log plaintext tokens.
 */
const encoder = new TextEncoder();
const decoder = new TextDecoder();

function decodeKeyMaterial(raw: string): Uint8Array {
  const trimmed = raw.trim();
  const padded = trimmed.replace(/-/g, "+").replace(/_/g, "/");
  const pad = padded.length % 4 === 0 ? "" : "=".repeat(4 - (padded.length % 4));
  const binary = atob(padded + pad);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

export function qboEncryptionKeyBytes(): Uint8Array {
  const raw = process.env.QBO_TOKEN_ENCRYPTION_KEY?.trim();
  if (!raw) {
    if (process.env.NODE_ENV === "production") {
      throw new Error("QBO_TOKEN_ENCRYPTION_KEY is required in production.");
    }
    // Local/dev only. Production must set the Worker secret.
    return encoder.encode("canaan-dev-qbo-token-key-32byte!");
  }
  const bytes = decodeKeyMaterial(raw);
  if (bytes.length !== 32) {
    throw new Error("QBO_TOKEN_ENCRYPTION_KEY must decode to 32 bytes.");
  }
  return bytes;
}

async function aesKey() {
  const keyBytes = Uint8Array.from(qboEncryptionKeyBytes());
  return crypto.subtle.importKey("raw", keyBytes, { name: "AES-GCM" }, false, [
    "encrypt",
    "decrypt",
  ]);
}

function bytesToBase64(bytes: Uint8Array) {
  let binary = "";
  for (const value of bytes) {
    binary += String.fromCharCode(value);
  }
  return btoa(binary);
}

function base64ToBytes(value: string) {
  const binary = atob(value);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

/** Returns `v1.<iv>.<ciphertext>` (standard base64). */
export async function encryptSecret(plaintext: string): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const cipher = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv },
    await aesKey(),
    Uint8Array.from(encoder.encode(plaintext)),
  );
  return `v1.${bytesToBase64(iv)}.${bytesToBase64(new Uint8Array(cipher))}`;
}

export async function decryptSecret(payload: string): Promise<string> {
  const parts = payload.split(".");
  if (parts.length !== 3 || parts[0] !== "v1") {
    throw new Error("Unrecognized encrypted token format.");
  }
  const iv = base64ToBytes(parts[1]);
  const cipher = base64ToBytes(parts[2]);
  const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv }, await aesKey(), cipher);
  return decoder.decode(plain);
}
