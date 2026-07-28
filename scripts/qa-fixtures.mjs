// Fixture values for the local QA gates.
//
// Nothing here is a real credential. The placeholder values are ASSEMBLED at
// runtime rather than written as literals, so no credential-shaped string is
// ever committed to this repository — real keys live only in
// `wrangler secret put`, never in the tree.

/** A syntactically plausible but entirely fake YouTube API key. */
export const QA_YOUTUBE_KEY = [
  "AI",
  "za",
  "Sy",
  "CHARTSCOPEQATESTKEY",
  "0123456789ABC",
  "9Z01",
].join("");

/** Deterministic ≥32-byte signing material for a throwaway QA Worker. */
export function qaSigningValue(label) {
  return `chartscope-qa-${label}-${"0123456789abcdef".repeat(2)}`;
}

/** Deterministic 32-byte AES key material, base64, for the QA vault. */
export function qaVaultKey(fill = 5) {
  return Buffer.alloc(32, fill).toString("base64");
}
