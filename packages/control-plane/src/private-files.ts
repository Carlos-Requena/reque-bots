import { createHash } from "node:crypto";
import {
  chmodSync,
  closeSync,
  constants,
  fchmodSync,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync
} from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { ControlPlaneError } from "./errors.js";

const SAFE_SEGMENT_RE = /^[A-Za-z0-9_-]{1,128}$/;
const READ_FLAGS = constants.O_RDONLY | constants.O_NOFOLLOW;
const CREATE_FLAGS = constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY | constants.O_NOFOLLOW;

/** Tells whether `path` lies strictly below `root`, from the paths alone. */
export function isInside(root: string, path: string): boolean {
  const rel = relative(root, path);
  return rel.length > 0 && rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

/** Creates or tightens a 0700 directory and refuses one that is a symbolic link. */
export function makePrivateDirectory(path: string, noun: string): void {
  mkdirSync(path, { recursive: true, mode: 0o700 });
  if (lstatSync(path).isSymbolicLink()) {
    throw new ControlPlaneError("forbidden", `${noun} directory cannot be a symbolic link.`);
  }
  chmodSync(path, 0o700);
}

/** Creates a new 0600 file. It never opens an existing entry or follows a link. */
export function createPrivateFile(path: string, bytes: Uint8Array): void {
  const descriptor = openSync(path, CREATE_FLAGS, 0o600);
  try {
    fchmodSync(descriptor, 0o600);
    writeFileSync(descriptor, bytes);
  } finally {
    closeSync(descriptor);
  }
}

function readRegularFile(path: string, expectedBytes: number, maxBytes: number): Buffer | undefined {
  let descriptor: number;
  try {
    descriptor = openSync(path, READ_FLAGS);
  } catch {
    return undefined;
  }
  try {
    const stats = fstatSync(descriptor);
    return stats.isFile() && stats.size === expectedBytes && stats.size <= maxBytes
      ? readFileSync(descriptor)
      : undefined;
  } finally {
    closeSync(descriptor);
  }
}

/** `noun` starts the messages about one entry, such as "An attachment", and `plural` the others. */
export interface PrivateFileStoreOptions {
  readonly directory: string;
  readonly noun: string;
  readonly plural: string;
  readonly maxBytes: number;
}

/**
 * Private files under `<database dir>/<directory>/<session>/<file name>`: directories are 0700 and
 * files 0600. A stored path must be canonical and name an entry of a real directory inside the root;
 * an entry that is a symbolic link, wherever it points, is neither read nor removed. Files are opened
 * with `O_NOFOLLOW` and checked through their descriptor, and new files are created with `O_EXCL`, so
 * a link swapped in after a check is never followed. A `:memory:` database has no private files.
 */
export class PrivateFileStore {
  private readonly root: string | undefined;

  constructor(
    databasePath: string,
    private readonly options: PrivateFileStoreOptions
  ) {
    this.root =
      databasePath === ":memory:"
        ? undefined
        : join(dirname(resolve(databasePath)), options.directory);
  }

  private requireRoot(): string {
    if (this.root === undefined) {
      throw new ControlPlaneError("invalid", `${this.options.plural} need a database file.`);
    }
    makePrivateDirectory(this.root, this.options.noun);
    return realpathSync(this.root);
  }

  private locate(storagePath: string): string | undefined {
    const { noun } = this.options;
    const root = this.requireRoot();
    const candidate = resolve(root, storagePath);
    if (!isInside(root, candidate) || relative(root, candidate) !== storagePath) {
      throw new ControlPlaneError("forbidden", `${noun} path left its storage directory.`);
    }
    const stats = lstatSync(candidate, { throwIfNoEntry: false });
    if (stats === undefined) {
      return undefined;
    }
    if (stats.isSymbolicLink() || realpathSync(dirname(candidate)) !== dirname(candidate)) {
      throw new ControlPlaneError("forbidden", `${noun} on disk cannot be a symbolic link.`);
    }
    return candidate;
  }

  write(sessionId: string, fileName: string, bytes: Uint8Array): string {
    const { noun } = this.options;
    const root = this.requireRoot();
    const segment = SAFE_SEGMENT_RE.test(sessionId)
      ? sessionId
      : createHash("sha256").update(sessionId).digest("hex").slice(0, 32);
    const directory = join(root, segment);
    makePrivateDirectory(directory, noun);
    const path = join(directory, fileName);
    if (!isInside(root, realpathSync(directory)) || dirname(path) !== directory) {
      throw new ControlPlaneError("forbidden", `${noun} path left its storage directory.`);
    }
    createPrivateFile(path, bytes);
    return relative(root, path);
  }

  read(storagePath: string, expectedBytes: number): Buffer | undefined {
    const path = this.locate(storagePath);
    return path === undefined
      ? undefined
      : readRegularFile(path, expectedBytes, this.options.maxBytes);
  }

  remove(storagePath: string): void {
    const path = this.locate(storagePath);
    if (path !== undefined) {
      rmSync(path, { force: true });
    }
  }
}
