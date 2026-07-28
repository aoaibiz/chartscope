// AES-256-GCM at-rest encryption for a person's own provider key.
//
// A WebCrypto port of the same scheme used elsewhere in this organisation,
// so it runs inside a Worker. The rules:
//
//   * key material comes from a Worker secret, never from the repo;
//   * with no usable key material, encryption is UNAVAILABLE and saving THROWS
//     (`EncryptionRequiredError`) — a member secret is never written in clear;
//   * the wire format is versioned so a future scheme can be added without
//     touching v1 records;
//   * decryption fails closed on any malformed input, version mismatch, wrong
//     key, or failed authentication tag.
//
// WebCrypto appends the 16-byte GCM tag to the ciphertext instead of exposing
// it separately, so the wire is `v1.<iv>.<ciphertext+tag>` rather than the
// Node module's four-part form.

const WIRE_VERSION = "v1";
const IV_BYTES = 12; // NIST SP 800-38D recommended GCM IV length
const KEY_BYTES = 32; // AES-256
const encoder = new TextEncoder();
const decoder = new TextDecoder();

export class EncryptionRequiredError extends Error {
  constructor() {
    super("ENC_KEY_UNAVAILABLE");
    this.name = "EncryptionRequiredError";
  }
}

export class CiphertextError extends Error {
  constructor(message = "CIPHERTEXT_MALFORMED") {
    super(message);
    this.name = "CiphertextError";
  }
}

export function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary)
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/u, "");
}

export function base64UrlToBytes(value: string): Uint8Array | null {
  if (!/^[A-Za-z0-9_-]+$/u.test(value) || value.length % 4 === 1) {
    return null;
  }
  const remainder = value.length % 4;
  const padded =
    value.replaceAll("-", "+").replaceAll("_", "/") +
    (remainder === 0 ? "" : "=".repeat(4 - remainder));
  try {
    return Uint8Array.from(atob(padded), (character) =>
      character.charCodeAt(0),
    );
  } catch {
    return null;
  }
}

function decodeKeyMaterial(material: string | undefined): Uint8Array | null {
  const trimmed = (material ?? "").trim();
  if (!trimmed) {
    return null;
  }
  const standard = trimmed.replaceAll("-", "+").replaceAll("_", "/");
  let raw: Uint8Array;
  try {
    const padded =
      standard + "=".repeat((4 - (standard.length % 4)) % 4);
    raw = Uint8Array.from(atob(padded), (character) =>
      character.charCodeAt(0),
    );
  } catch {
    return null;
  }
  return raw.byteLength === KEY_BYTES ? raw : null;
}

/** True when a valid 32-byte key is configured, so encryption may be used. */
export function isEncryptionAvailable(material: string | undefined): boolean {
  return decodeKeyMaterial(material) !== null;
}

async function importKey(material: string | undefined): Promise<CryptoKey> {
  const raw = decodeKeyMaterial(material);
  if (!raw) {
    throw new EncryptionRequiredError();
  }
  return crypto.subtle.importKey(
    "raw",
    raw as unknown as BufferSource,
    { name: "AES-GCM" },
    false,
    ["decrypt", "encrypt"],
  );
}

export async function encryptSecret(
  material: string | undefined,
  plaintext: string,
): Promise<string> {
  const key = await importKey(material);
  const iv = new Uint8Array(IV_BYTES);
  crypto.getRandomValues(iv);
  const sealed = new Uint8Array(
    await crypto.subtle.encrypt(
      { iv: iv as unknown as BufferSource, name: "AES-GCM" },
      key,
      encoder.encode(plaintext) as unknown as BufferSource,
    ),
  );
  return `${WIRE_VERSION}.${bytesToBase64Url(iv)}.${bytesToBase64Url(sealed)}`;
}

export async function decryptSecret(
  material: string | undefined,
  wire: string,
): Promise<string> {
  const key = await importKey(material);
  const parts = String(wire).split(".");
  if (parts.length !== 3) {
    throw new CiphertextError();
  }
  if (parts[0] !== WIRE_VERSION) {
    throw new CiphertextError(
      `CIPHERTEXT_UNSUPPORTED_VERSION: ${parts[0] || "unknown"}`,
    );
  }
  const iv = base64UrlToBytes(parts[1]);
  const sealed = base64UrlToBytes(parts[2]);
  if (!iv || iv.byteLength !== IV_BYTES || !sealed || sealed.byteLength === 0) {
    throw new CiphertextError();
  }
  let opened: ArrayBuffer;
  try {
    opened = await crypto.subtle.decrypt(
      { iv: iv as unknown as BufferSource, name: "AES-GCM" },
      key,
      sealed as unknown as BufferSource,
    );
  } catch {
    throw new CiphertextError("CIPHERTEXT_AUTHENTICATION_FAILED");
  }
  return decoder.decode(opened);
}

/**
 * Stable, non-reversible identifier for a stored secret. Used for quota
 * bookkeeping and rotation detection; safe to keep next to the ciphertext.
 */
export async function fingerprintSecret(plaintext: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    encoder.encode(plaintext) as unknown as BufferSource,
  );
  return [...new Uint8Array(digest)]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

/** The only part of a secret that may ever be shown again. */
export function maskSecret(plaintext: string): string {
  return plaintext.length <= 4 ? "" : plaintext.slice(-4);
}
