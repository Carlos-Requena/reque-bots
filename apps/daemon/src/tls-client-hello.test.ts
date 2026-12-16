import { once } from "node:events";
import { Duplex } from "node:stream";
import { connect } from "node:tls";
import { beforeAll, describe, expect, it } from "vitest";
import {
  ClientHelloReader,
  MAX_CLIENT_HELLO_BYTES,
  readClientHello
} from "./tls-client-hello.js";

const HOST = "api.example.com";

async function captureHello(servername?: string): Promise<Buffer> {
  const sent = new Duplex({
    read: () => undefined,
    write(chunk: Buffer, _encoding, done) {
      sent.emit("hello", chunk);
      done();
    }
  });
  const captured = once(sent, "hello") as Promise<[Buffer]>;
  const socket = connect({ socket: sent, ...(servername === undefined ? {} : { servername }) });
  socket.on("error", () => undefined);
  const [hello] = await captured;
  socket.destroy();
  return hello;
}

const u8 = (value: number) => Buffer.from([value]);
const u16 = (value: number) => Buffer.from([value >> 8, value & 0xff]);
const u24 = (value: number) => Buffer.concat([u8(value >> 16), u16(value & 0xffff)]);
const record = (payload: Buffer, type = 0x16) =>
  Buffer.concat([u8(type), u16(0x0301), u16(payload.length), payload]);
const extension = (type: number, data: Buffer) =>
  Buffer.concat([u16(type), u16(data.length), data]);
const nameEntry = (name: string, type = 0) =>
  Buffer.concat([u8(type), u16(name.length), Buffer.from(name, "latin1")]);
const serverName = (...entries: readonly Buffer[]) => {
  const list = Buffer.concat(entries);
  return extension(0, Buffer.concat([u16(list.length), list]));
};

function handshake(extensions: readonly Buffer[] | undefined, trailing = Buffer.alloc(0)): Buffer {
  const list = Buffer.concat(extensions ?? []);
  const body = Buffer.concat([
    ...[u16(0x0303), Buffer.alloc(32), u8(0), u16(2), u16(0x1301), u8(1), u8(0)],
    ...(extensions === undefined ? [] : [u16(list.length), list]),
    trailing
  ]);
  return Buffer.concat([u8(1), u24(body.length), body]);
}

const reasonOf = (bytes: Buffer): string => {
  const reading = readClientHello(bytes);
  return reading.status === "invalid" ? reading.reason : reading.status;
};

describe("readClientHello", () => {
  let hello: Buffer;

  beforeAll(async () => {
    hello = await captureHello(HOST);
  });

  it("reads the server name that a real TLS client sends, in lowercase", async () => {
    const complete = { status: "complete", serverName: HOST };
    expect(readClientHello(hello)).toEqual(complete);
    expect(readClientHello(await captureHello("API.Example.com"))).toEqual(complete);
    expect(readClientHello(Buffer.concat([hello, record(Buffer.from("early"), 0x17)]))).toEqual(
      complete
    );
    expect(reasonOf(await captureHello())).toContain("names no server");
  });

  it("waits for a hello that arrives in pieces, or in many records", () => {
    for (let length = 0; length < hello.length; length += 1) {
      expect(readClientHello(hello.subarray(0, length)), String(length)).toEqual({
        status: "incomplete"
      });
    }
    const message = hello.subarray(5);
    const pieces = Array.from({ length: Math.ceil(message.length / 7) }, (_, index) =>
      record(message.subarray(index * 7, index * 7 + 7))
    );
    expect(readClientHello(Buffer.concat(pieces))).toMatchObject({ serverName: HOST });
    expect(readClientHello(Buffer.concat(pieces.slice(0, -1)))).toEqual({ status: "incomplete" });
  });

  it("refuses whatever is not a ClientHello from its first bytes on", () => {
    for (const bytes of [
      Buffer.from("G"),
      Buffer.from("GET / HTTP/1.1\r\nHost: evil.example.com\r\n\r\n"),
      Buffer.from("SSH-2.0-OpenSSH_9.9\r\n"),
      Buffer.from([0x80, 0x2e, 0x01, 0x03, 0x01]),
      Buffer.from([0x16, 0x02]),
      record(Buffer.from("x"), 0x17),
      record(Buffer.from([2, 0, 0, 0]))
    ]) {
      expect(reasonOf(bytes), bytes.toString("hex")).toContain("does not start with");
    }
  });

  it("refuses a hello without exactly one visible server name", () => {
    const named = serverName(nameEntry(HOST));
    expect(readClientHello(record(handshake([named])))).toMatchObject({ serverName: HOST });
    expect(readClientHello(record(handshake([serverName(nameEntry(`${HOST}\0.evil`))])))).toEqual({
      status: "complete",
      serverName: `${HOST}\0.evil`
    });
    for (const extensions of [undefined, [], [extension(10, u16(0))]]) {
      expect(reasonOf(record(handshake(extensions)))).toContain("names no server");
    }
    expect(reasonOf(record(handshake([serverName(nameEntry(HOST, 1))])))).toContain("no server");
    expect(reasonOf(record(handshake([named, extension(0xfe0d, u8(0))])))).toContain("encrypts");
    for (const malformed of [
      handshake([named, named]),
      handshake([serverName(nameEntry(HOST), nameEntry("evil.example.com"))]),
      handshake([serverName()]),
      handshake([extension(0, Buffer.alloc(0))]),
      handshake([extension(0, Buffer.concat([u16(9), nameEntry("a")]))]),
      handshake([extension(0, Buffer.concat([u16(4), nameEntry("a"), u8(0)]))]),
      handshake([Buffer.from([0])]),
      handshake([named], u8(0)),
      Buffer.concat([handshake([named]), u8(0)]),
      Buffer.from([1, 0, 0, 0])
    ]) {
      expect(reasonOf(record(malformed)), malformed.toString("hex")).toContain("malformed");
    }
    expect(reasonOf(record(Buffer.alloc(0)))).toContain("malformed");
  });

  it("bounds the hello, and never throws on damaged bytes", () => {
    const padded = handshake([extension(21, Buffer.alloc(MAX_CLIENT_HELLO_BYTES))]);
    expect(reasonOf(record(padded.subarray(0, 200)))).toContain("too large");
    expect(reasonOf(Buffer.from([0x16, 3, 1, 0xff, 0xff]))).toContain("too large");
    const endless = Buffer.concat(
      Array.from({ length: MAX_CLIENT_HELLO_BYTES / 6 + 1 }, (_, index) =>
        record(Buffer.from([index === 0 ? 1 : 0]))
      )
    );
    expect(readClientHello(endless).status).toBe("invalid");
    for (let index = 0; index < hello.length; index += 1) {
      for (const value of [0x00, 0x01, 0x7f, 0xff]) {
        const damaged = Buffer.from(hello);
        damaged[index] = value;
        expect(() => readClientHello(damaged)).not.toThrow();
      }
    }
  });

  it("parses incrementally across 1-byte chunks and bounds huge fragmented hellos linearly", () => {
    const reader = new ClientHelloReader();
    let last = reader.push(Buffer.alloc(0));
    expect(last).toEqual({ status: "incomplete" });
    for (let index = 0; index < hello.length; index += 1) {
      last = reader.push(hello.subarray(index, index + 1));
      if (index < hello.length - 1) {
        expect(last).toEqual({ status: "incomplete" });
      }
    }
    expect(last).toEqual({ status: "complete", serverName: HOST });
    expect(Buffer.concat(reader.takeBuffered())).toEqual(hello);

    const fragmented = new ClientHelloReader();
    const declaredBody = MAX_CLIENT_HELLO_BYTES - 10;
    const prefix = Buffer.from([1, (declaredBody >> 16) & 0xff, (declaredBody >> 8) & 0xff, declaredBody & 0xff]);
    const startedAt = performance.now();
    let outcome = fragmented.push(record(prefix));
    expect(outcome).toEqual({ status: "incomplete" });
    const oneByteRecord = record(Buffer.from([0]));
    for (let index = 0; index < MAX_CLIENT_HELLO_BYTES && outcome.status === "incomplete"; index += 1) {
      for (let byte = 0; byte < oneByteRecord.length && outcome.status === "incomplete"; byte += 1) {
        outcome = fragmented.push(oneByteRecord.subarray(byte, byte + 1));
      }
    }
    expect(outcome).toMatchObject({ status: "invalid", reason: expect.stringContaining("too large") });
    expect(performance.now() - startedAt).toBeLessThan(2000);
  });
});
