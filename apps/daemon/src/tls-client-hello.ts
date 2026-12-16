/**
 * What the first bytes of a TLS connection say. `serverName` is lowercase and exactly as sent, so a
 * caller must compare it, not trust it.
 */
export type ClientHelloReading =
  | { readonly status: "incomplete" }
  | { readonly status: "invalid"; readonly reason: string }
  | { readonly status: "complete"; readonly serverName: string };

/** The most bytes of a connection that are read to find its ClientHello. */
export const MAX_CLIENT_HELLO_BYTES = 16 * 1024;

const RECORD_HEADER_BYTES = 5;
const HANDSHAKE_HEADER_BYTES = 4;
const HANDSHAKE_RECORD = 0x16;
const TLS_MAJOR_VERSION = 0x03;
const CLIENT_HELLO = 0x01;
const RANDOM_BYTES = 32;
const SERVER_NAME_EXTENSION = 0x0000;
const ENCRYPTED_CLIENT_HELLO_EXTENSION = 0xfe0d;
const HOST_NAME_ENTRY = 0x00;

const NOT_TLS = "The tunnel does not start with a TLS ClientHello.";
const MALFORMED = "The TLS ClientHello is malformed.";
const TOO_LARGE = "The TLS ClientHello is too large.";
const NO_SERVER_NAME = "The TLS ClientHello names no server.";
const HIDDEN_SERVER_NAME = "The TLS ClientHello encrypts its server name.";

class ClientHelloError extends Error {}

class ByteReader {
  private offset = 0;

  constructor(private readonly bytes: Buffer) {}

  get isAtEnd(): boolean {
    return this.offset === this.bytes.length;
  }

  take(length: number): Buffer {
    const end = this.offset + length;
    if (end > this.bytes.length) {
      throw new ClientHelloError(MALFORMED);
    }
    const slice = this.bytes.subarray(this.offset, end);
    this.offset = end;
    return slice;
  }

  integer(byteLength: 1 | 2 | 3): number {
    return this.take(byteLength).readUIntBE(0, byteLength);
  }

  vector(lengthBytes: 1 | 2): ByteReader {
    return new ByteReader(this.take(this.integer(lengthBytes)));
  }

  assertEnd(): void {
    if (!this.isAtEnd) {
      throw new ClientHelloError(MALFORMED);
    }
  }
}

function readExtensions(body: Buffer): ReadonlyMap<number, ByteReader> {
  const hello = new ByteReader(body);
  hello.take(2 + RANDOM_BYTES);
  hello.vector(1);
  hello.vector(2);
  hello.vector(1);
  const extensions = new Map<number, ByteReader>();
  if (hello.isAtEnd) {
    return extensions;
  }
  const entries = hello.vector(2);
  hello.assertEnd();
  while (!entries.isAtEnd) {
    const type = entries.integer(2);
    if (extensions.has(type)) {
      throw new ClientHelloError(MALFORMED);
    }
    extensions.set(type, entries.vector(2));
  }
  return extensions;
}

function readServerName(body: Buffer): string {
  const extensions = readExtensions(body);
  if (extensions.has(ENCRYPTED_CLIENT_HELLO_EXTENSION)) {
    throw new ClientHelloError(HIDDEN_SERVER_NAME);
  }
  const extension = extensions.get(SERVER_NAME_EXTENSION);
  if (extension === undefined) {
    throw new ClientHelloError(NO_SERVER_NAME);
  }
  const names = extension.vector(2);
  extension.assertEnd();
  if (names.integer(1) !== HOST_NAME_ENTRY) {
    throw new ClientHelloError(NO_SERVER_NAME);
  }
  const name = names.take(names.integer(2)).toString("latin1");
  names.assertEnd();
  return name.toLowerCase();
}

/**
 * Incremental parser for the TLS ClientHello at the start of a connection. Each incoming chunk is
 * inspected once in linear time without copying or reparsing earlier chunks, while retaining the
 * raw chunks until the caller forwards or discards them.
 */
export class ClientHelloReader {
  private readonly rawChunks: Buffer[] = [];
  private readonly recordHeader = Buffer.allocUnsafe(RECORD_HEADER_BYTES);
  private readonly handshakeHeader = Buffer.allocUnsafe(HANDSHAKE_HEADER_BYTES);
  private readonly handshakeParts: Buffer[] = [];
  private recordHeaderFilled = 0;
  private recordRemaining = 0;
  private handshakeHeaderFilled = 0;
  private expectedHandshakeBytes: number | undefined;
  private handshakeCollected = 0;
  private inspectedRawBytes = 0;
  private result: ClientHelloReading | undefined;

  get hasBytes(): boolean {
    return this.rawChunks.length > 0;
  }

  takeBuffered(): readonly Buffer[] {
    const chunks = this.rawChunks.slice();
    this.rawChunks.length = 0;
    return chunks;
  }

  discard(): void {
    this.rawChunks.length = 0;
    this.handshakeParts.length = 0;
  }

  push(chunk: Buffer): ClientHelloReading {
    if (this.result !== undefined) {
      return this.result;
    }
    if (chunk.length === 0) {
      return { status: "incomplete" };
    }
    try {
      const serverName = this.consume(chunk);
      this.rawChunks.push(chunk);
      if (serverName !== undefined) {
        this.result = { status: "complete", serverName };
        return this.result;
      }
      if (this.inspectedRawBytes >= MAX_CLIENT_HELLO_BYTES) {
        return this.fail(TOO_LARGE);
      }
      return { status: "incomplete" };
    } catch (error) {
      if (error instanceof ClientHelloError) {
        return this.fail(error.message);
      }
      throw error;
    }
  }

  private fail(reason: string): ClientHelloReading {
    this.discard();
    this.result = { status: "invalid", reason };
    return this.result;
  }

  private consume(chunk: Buffer): string | undefined {
    let offset = 0;
    while (offset < chunk.length) {
      if (this.recordRemaining === 0) {
        const needed = RECORD_HEADER_BYTES - this.recordHeaderFilled;
        const count = Math.min(needed, chunk.length - offset);
        chunk.copy(this.recordHeader, this.recordHeaderFilled, offset, offset + count);
        this.recordHeaderFilled += count;
        this.inspectedRawBytes += count;
        offset += count;
        if (this.recordHeader[0] !== HANDSHAKE_RECORD) {
          throw new ClientHelloError(NOT_TLS);
        }
        if (this.recordHeaderFilled > 1 && this.recordHeader[1] !== TLS_MAJOR_VERSION) {
          throw new ClientHelloError(NOT_TLS);
        }
        if (this.recordHeaderFilled < RECORD_HEADER_BYTES) {
          return undefined;
        }
        const length = this.recordHeader.readUInt16BE(3);
        if (length === 0) {
          throw new ClientHelloError(MALFORMED);
        }
        if (this.inspectedRawBytes + length > MAX_CLIENT_HELLO_BYTES) {
          throw new ClientHelloError(TOO_LARGE);
        }
        if (
          this.expectedHandshakeBytes !== undefined &&
          this.handshakeCollected + length > this.expectedHandshakeBytes
        ) {
          throw new ClientHelloError(MALFORMED);
        }
        this.recordRemaining = length;
        this.recordHeaderFilled = 0;
        continue;
      }

      const take = Math.min(this.recordRemaining, chunk.length - offset);
      const fragment = chunk.subarray(offset, offset + take);
      offset += take;
      this.recordRemaining -= take;
      this.inspectedRawBytes += take;

      if (this.handshakeHeaderFilled < HANDSHAKE_HEADER_BYTES) {
        const headerTake = Math.min(
          HANDSHAKE_HEADER_BYTES - this.handshakeHeaderFilled,
          fragment.length
        );
        fragment.copy(this.handshakeHeader, this.handshakeHeaderFilled, 0, headerTake);
        this.handshakeHeaderFilled += headerTake;
        if (this.handshakeHeader[0] !== CLIENT_HELLO) {
          throw new ClientHelloError(NOT_TLS);
        }
        if (this.handshakeHeaderFilled === HANDSHAKE_HEADER_BYTES) {
          const total = HANDSHAKE_HEADER_BYTES + this.handshakeHeader.readUIntBE(1, 3);
          if (total > MAX_CLIENT_HELLO_BYTES) {
            throw new ClientHelloError(TOO_LARGE);
          }
          this.expectedHandshakeBytes = total;
        }
      }

      this.handshakeParts.push(fragment);
      this.handshakeCollected += fragment.length;

      if (this.expectedHandshakeBytes !== undefined) {
        if (this.handshakeCollected + this.recordRemaining > this.expectedHandshakeBytes) {
          throw new ClientHelloError(MALFORMED);
        }
        if (this.handshakeCollected === this.expectedHandshakeBytes) {
          const handshake = Buffer.concat(this.handshakeParts, this.handshakeCollected);
          this.handshakeParts.length = 0;
          return readServerName(handshake.subarray(HANDSHAKE_HEADER_BYTES));
        }
      }
    }
    return undefined;
  }
}

/**
 * Reads the server name of the TLS ClientHello that `bytes` starts with, which may span several
 * records. A hello that is not plain TLS, is malformed or over `MAX_CLIENT_HELLO_BYTES`, or does not
 * name exactly one server is `invalid`. So is one with Encrypted Client Hello, even a placeholder,
 * because the name that the server acts on is then hidden.
 */
export function readClientHello(bytes: Buffer): ClientHelloReading {
  return new ClientHelloReader().push(bytes);
}
