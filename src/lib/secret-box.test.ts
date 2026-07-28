import { webcrypto } from "node:crypto";

import { beforeAll, describe, expect, it } from "vitest";

import {
  CiphertextError,
  decryptSecret,
  encryptSecret,
  EncryptionRequiredError,
  fingerprintSecret,
  isEncryptionAvailable,
  maskSecret,
} from "./secret-box";

beforeAll(() => {
  if (!globalThis.crypto?.subtle) {
    Object.defineProperty(globalThis, "crypto", { value: webcrypto });
  }
});

const material = Buffer.alloc(32, 7).toString("base64");
const otherMaterial = Buffer.alloc(32, 9).toString("base64");
// Assembled rather than written as a literal, so no credential-shaped
// string is ever committed to this repository.
const secret = ["AI", "za", "Sy", "TEST".repeat(8), "01"].join("");

describe("key material", () => {
  it("requires exactly 32 bytes", () => {
    expect(isEncryptionAvailable(material)).toBe(true);
    expect(isEncryptionAvailable(Buffer.alloc(16).toString("base64"))).toBe(
      false,
    );
    expect(isEncryptionAvailable("not base64 !!")).toBe(false);
    expect(isEncryptionAvailable(undefined)).toBe(false);
    expect(isEncryptionAvailable("")).toBe(false);
  });

  it("refuses to encrypt without key material instead of storing plaintext", async () => {
    await expect(encryptSecret(undefined, secret)).rejects.toBeInstanceOf(
      EncryptionRequiredError,
    );
    await expect(encryptSecret("", secret)).rejects.toBeInstanceOf(
      EncryptionRequiredError,
    );
  });
});

describe("round trip", () => {
  it("returns the original value", async () => {
    const wire = await encryptSecret(material, secret);

    expect(wire.startsWith("v1.")).toBe(true);
    expect(wire).not.toContain(secret);
    await expect(decryptSecret(material, wire)).resolves.toBe(secret);
  });

  it("uses a fresh IV so the same secret never produces the same wire", async () => {
    const first = await encryptSecret(material, secret);
    const second = await encryptSecret(material, secret);

    expect(first).not.toBe(second);
  });

  it("survives multi-byte text", async () => {
    const wire = await encryptSecret(material, "鍵🔑テスト");

    await expect(decryptSecret(material, wire)).resolves.toBe("鍵🔑テスト");
  });
});

describe("fail closed", () => {
  it("rejects a wrong key", async () => {
    const wire = await encryptSecret(material, secret);

    await expect(decryptSecret(otherMaterial, wire)).rejects.toBeInstanceOf(
      CiphertextError,
    );
  });

  it("rejects a tampered ciphertext", async () => {
    const wire = await encryptSecret(material, secret);
    const parts = wire.split(".");
    const flipped = `${parts[0]}.${parts[1]}.${parts[2].slice(0, -2)}AA`;

    await expect(decryptSecret(material, flipped)).rejects.toBeInstanceOf(
      CiphertextError,
    );
  });

  it.each([
    "",
    "v1.only-two",
    "v1..",
    "v2.aaaa.bbbb",
    "plain-text-secret",
  ])("rejects the malformed wire %s", async (wire) => {
    await expect(decryptSecret(material, wire)).rejects.toBeInstanceOf(
      CiphertextError,
    );
  });

  it("names an unsupported future version clearly", async () => {
    await expect(decryptSecret(material, "v2.aaaa.bbbb")).rejects.toThrow(
      /UNSUPPORTED_VERSION/u,
    );
  });
});

describe("derived, showable values", () => {
  it("fingerprints stably without revealing the secret", async () => {
    const digest = await fingerprintSecret(secret);

    expect(digest).toMatch(/^[0-9a-f]{64}$/u);
    expect(digest).not.toContain(secret.slice(0, 8));
    await expect(fingerprintSecret(secret)).resolves.toBe(digest);
    await expect(fingerprintSecret(`${secret}x`)).resolves.not.toBe(digest);
  });

  it("masks down to the last four characters only", () => {
    expect(maskSecret(secret)).toBe(secret.slice(-4));
    expect(maskSecret(secret)).toHaveLength(4);
    expect(maskSecret("abc")).toBe("");
  });
});
