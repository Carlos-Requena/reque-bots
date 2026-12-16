import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { closeSync, constants, fstatSync, fsyncSync, openSync, readFileSync, writeSync } from "node:fs";
import { ControlPlaneError } from "./errors.js";

export const MASTER_KEY_BYTES = 32;

const ALGORITHM = "aes-256-gcm";
const IV_BYTES = 12;
const TAG_BYTES = 16;
const FORMAT_VERSION = "v1";

export interface MasterKeySource {
  readonly databasePath: string;
  readonly masterKey?: Uint8Array | undefined;
  readonly hasSealedValues: () => boolean;
}

export function masterKeyPath(databasePath: string): string {
  return `${databasePath}.vault-key`;
}

function assertKey(key: Uint8Array, origin: string): Buffer {
  if (key.byteLength !== MASTER_KEY_BYTES) {
    throw new ControlPlaneError("conflict", `${origin} must hold exactly ${MASTER_KEY_BYTES} bytes.`);
  }
  return Buffer.from(key);
}

function isErrorCode(error: unknown, code: string): boolean {
  return error instanceof Error && (error as NodeJS.ErrnoException).code === code;
}

function readKeyFile(path: string): Buffer | undefined {
  let descriptor: number;
  try {
    descriptor = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  } catch (error) {
    if (isErrorCode(error, "ENOENT")) {
      return undefined;
    }
    throw new ControlPlaneError("conflict", "The vault key file could not be read.");
  }
  try {
    const stats = fstatSync(descriptor);
    if (!stats.isFile() || (stats.mode & 0o077) !== 0) {
      throw new ControlPlaneError(
        "conflict",
        "The vault key must be a regular file that only its owner can read (chmod 600)."
      );
    }
    return assertKey(readFileSync(descriptor), "The vault key");
  } catch (error) {
    if (error instanceof ControlPlaneError) {
      throw error;
    }
    throw new ControlPlaneError("conflict", "The vault key file could not be read.");
  } finally {
    closeSync(descriptor);
  }
}

function createKeyFile(path: string): Buffer {
  const key = randomBytes(MASTER_KEY_BYTES);
  let descriptor: number;
  try {
    descriptor = openSync(path, "wx", 0o600);
  } catch {
    throw new ControlPlaneError("conflict", "The vault key file could not be created.");
  }
  try {
    writeSync(descriptor, key);
    fsyncSync(descriptor);
  } catch {
    throw new ControlPlaneError("conflict", "The vault key file could not be written.");
  } finally {
    closeSync(descriptor);
  }
  return key;
}

function loadMasterKey(source: MasterKeySource): Buffer {
  if (source.masterKey !== undefined) {
    return assertKey(source.masterKey, "The vault master key");
  }
  if (source.databasePath === ":memory:") {
    return randomBytes(MASTER_KEY_BYTES);
  }
  const path = masterKeyPath(source.databasePath);
  const existing = readKeyFile(path);
  if (existing !== undefined) {
    return existing;
  }
  if (source.hasSealedValues()) {
    throw new ControlPlaneError(
      "conflict",
      "The vault key is missing. Restore it, or delete every stored secret and hook."
    );
  }
  return createKeyFile(path);
}

/**
 * AES-256-GCM sealing under the control-plane master key. The key is loaded on first use, inside
 * the caller's write transaction, so two processes never create different keys. It is never
 * replaced while sealed values depend on it. `open` fails closed if the value, its tag, or the
 * associated data changed.
 */
export class VaultCipher {
  private key: Buffer | undefined;

  constructor(private readonly source: MasterKeySource) {}

  private masterKey(): Buffer {
    this.key ??= loadMasterKey(this.source);
    return this.key;
  }

  seal(plaintext: string, associatedData: string): string {
    const iv = randomBytes(IV_BYTES);
    const cipher = createCipheriv(ALGORITHM, this.masterKey(), iv, { authTagLength: TAG_BYTES });
    cipher.setAAD(Buffer.from(associatedData, "utf8"));
    const ciphertext = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
    return [
      FORMAT_VERSION,
      ...[iv, cipher.getAuthTag(), ciphertext].map((part) => part.toString("base64url"))
    ].join(".");
  }

  open(sealed: string, associatedData: string): string {
    const key = this.masterKey();
    const [version, iv = "", tag = "", ciphertext = ""] = sealed.split(".");
    try {
      if (version !== FORMAT_VERSION) {
        throw new Error("Unknown format.");
      }
      const decipher = createDecipheriv(ALGORITHM, key, Buffer.from(iv, "base64url"), {
        authTagLength: TAG_BYTES
      });
      decipher.setAAD(Buffer.from(associatedData, "utf8"));
      decipher.setAuthTag(Buffer.from(tag, "base64url"));
      return Buffer.concat([
        decipher.update(Buffer.from(ciphertext, "base64url")),
        decipher.final()
      ]).toString("utf8");
    } catch {
      throw new ControlPlaneError(
        "forbidden",
        "A stored secret failed its integrity check and was not used."
      );
    }
  }
}
