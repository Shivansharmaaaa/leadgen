import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";

/**
 * Encryption at rest for tokens that act as a business in someone else's
 * system. AES-256-GCM, so a changed byte fails to open instead of decrypting
 * to something else. `context` (the tenant id) is authenticated too: a token
 * copied onto another tenant's row does not open.
 */

const MIN_KEY_LENGTH = 32;

/** Unset, or too short to be a real key, means integrations are off. */
export function encryptionReady(): boolean {
  return (process.env.TOKEN_ENCRYPTION_KEY?.trim().length ?? 0) >= MIN_KEY_LENGTH;
}

function key(): Buffer {
  if (!encryptionReady()) throw new Error("TOKEN_ENCRYPTION_KEY is not set");
  return createHash("sha256").update(`leadgen-tokens:${process.env.TOKEN_ENCRYPTION_KEY!.trim()}`).digest();
}

export function seal(plain: string, context: string): string {
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", key(), iv).setAAD(Buffer.from(context));
  const body = Buffer.concat([c.update(plain, "utf8"), c.final()]);
  return ["v1", ...[iv, c.getAuthTag(), body].map((p) => p.toString("base64url"))].join(".");
}

/** Null when it was sealed with another key or for another context, or was altered. */
export function unseal(sealed: string, context: string): string | null {
  const [version, iv, tag, body] = sealed.split(".");
  if (version !== "v1" || !iv || !tag || !body) return null;
  try {
    const d = createDecipheriv("aes-256-gcm", key(), Buffer.from(iv, "base64url"), { authTagLength: 16 })
      .setAAD(Buffer.from(context)).setAuthTag(Buffer.from(tag, "base64url"));
    return Buffer.concat([d.update(Buffer.from(body, "base64url")), d.final()]).toString("utf8");
  } catch {
    return null;
  }
}
