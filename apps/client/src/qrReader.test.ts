import { encode } from "uqr";
import { afterEach, describe, expect, it, vi } from "vitest";
import { classifyQRError, createFrameReader, readQR } from "./qrReader.js";

const text = "requena-pair-v1 sample";

function pixels(isInverted = false): ImageData {
  const scale = 4;
  const { data, size } = encode(text, { ecc: "M", border: 4 });
  const width = size * scale;
  const bitmap = new Uint8ClampedArray(width * width * 4);
  for (let i = 0; i < width * width; i++) {
    const isDark = data[Math.floor(i / width / scale)]?.[Math.floor((i % width) / scale)] === true;
    const level = isDark === isInverted ? 255 : 0;
    bitmap.set([level, level, level, 255], i * 4);
  }
  return { width, height: width, data: bitmap, colorSpace: "srgb" };
}

function canvas() {
  const drawImage = vi.fn();
  const getContext = () => ({ drawImage, getImageData: () => pixels() });
  vi.stubGlobal("document", { createElement: () => ({ width: 0, height: 0, getContext }) });
  return drawImage;
}

function detector(detect: () => Promise<{ rawValue: string }[]>, formats = ["qr_code"]) {
  const spy = vi.fn(detect);
  vi.stubGlobal(
    "BarcodeDetector",
    class {
      static getSupportedFormats = async () => formats;
      detect = spy;
    }
  );
  return spy;
}

const video = { videoWidth: 1280, videoHeight: 720 } as HTMLVideoElement;

afterEach(() => vi.unstubAllGlobals());

describe("QR reader", () => {
  it("reads dark-on-light and light-on-dark codes", () => {
    expect(readQR(pixels())).toBe(text);
    expect(readQR(pixels(true))).toBe(text);
  });
  it("returns nothing for an image without a code", () => {
    const data = new Uint8ClampedArray(40 * 40 * 4).fill(255);
    expect(readQR({ width: 40, height: 40, data, colorSpace: "srgb" })).toBe("");
  });
  it("prefers the platform detector and reports every code in the frame", async () => {
    const drawImage = canvas();
    detector(async () => [{ rawValue: "one" }, { rawValue: "two" }]);
    expect(await (await createFrameReader())(video)).toEqual(["one", "two"]);
    expect(drawImage).not.toHaveBeenCalled();
  });
  it("falls back for good when the platform detector fails", async () => {
    canvas();
    const detect = detector(async () => {
      throw new DOMException("", "NotSupportedError");
    });
    const read = await createFrameReader();
    expect(await read(video)).toEqual([text]);
    expect(await read(video)).toEqual([text]);
    expect(detect).toHaveBeenCalledOnce();
  });
  it("skips a detector without QR support and alternates the full frame with a center crop", async () => {
    const drawImage = canvas();
    const detect = detector(async () => [], ["ean_13"]);
    const read = await createFrameReader();
    await read(video);
    await read(video);
    await read(video);
    expect(detect).not.toHaveBeenCalled();
    expect(drawImage.mock.calls.map((call) => call.slice(1))).toEqual([
      [0, 0, 1280, 720, 0, 0, 720, 405],
      [424, 144, 432, 432, 0, 0, 432, 432],
      [0, 0, 1280, 720, 0, 0, 720, 405]
    ]);
  });
  it.each([
    ["NotAllowedError", "No hay permiso para la cámara"],
    ["SecurityError", "No hay permiso para la cámara"],
    ["NotFoundError", "no tiene cámara"],
    ["OverconstrainedError", "no tiene cámara"],
    ["NotReadableError", "la usa otra app"],
    ["TypeError", "Aquí no se puede escanear"]
  ])("explains %s", (name, message) => {
    expect(classifyQRError(new DOMException("", name))).toContain(message);
  });
});
