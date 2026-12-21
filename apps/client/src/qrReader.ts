import jsQR from "jsqr";

const SCAN_INTERVAL_MS = 110;
const MAX_FRAME_SIDE = 720;
const CENTER_CROP = 0.6;

type FrameReader = (video: HTMLVideoElement) => Promise<string[]>;

export function readQR(pixels: ImageData): string {
  const decode: unknown = jsQR;
  if (typeof decode !== "function") throw new Error("QR reader unavailable.");
  const result: unknown = decode(pixels.data, pixels.width, pixels.height, {
    inversionAttempts: "attemptBoth"
  });
  return result && typeof result === "object" && "data" in result && typeof result.data === "string"
    ? result.data
    : "";
}

export function classifyQRError(error: unknown) {
  switch (error instanceof Error ? error.name : "") {
    case "NotAllowedError":
    case "SecurityError":
      return "Camera permission denied. Allow camera access in your device settings, or choose a photo.";
    case "NotFoundError":
    case "OverconstrainedError":
      return "No camera found on this device. Choose a photo instead.";
    case "NotReadableError":
    case "AbortError":
      return "The camera stopped or is in use by another app. Scan again, or choose a photo.";
    default:
      return "Live scanning is unavailable here. Choose a photo instead.";
  }
}

interface BarcodeDetectorLike {
  detect(source: HTMLVideoElement): Promise<readonly { rawValue: string }[]>;
}

interface BarcodeDetectorConstructor {
  new (options: { formats: string[] }): BarcodeDetectorLike;
  getSupportedFormats(): Promise<readonly string[]>;
}

async function createNativeDetector() {
  const { BarcodeDetector } = globalThis as { readonly BarcodeDetector?: BarcodeDetectorConstructor };
  try {
    if (!BarcodeDetector || !(await BarcodeDetector.getSupportedFormats()).includes("qr_code")) return;
    return new BarcodeDetector({ formats: ["qr_code"] });
  } catch {
    return;
  }
}

function createCanvasReader() {
  const canvas = document.createElement("canvas");
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) throw new Error("Canvas unavailable.");
  let isCropped = false;
  return (video: HTMLVideoElement) => {
    const { videoWidth, videoHeight } = video;
    const side = Math.min(videoWidth, videoHeight) * CENTER_CROP;
    const width = isCropped ? side : videoWidth;
    const height = isCropped ? side : videoHeight;
    isCropped = !isCropped;
    const scale = Math.min(1, MAX_FRAME_SIDE / Math.max(width, height));
    canvas.width = Math.round(width * scale);
    canvas.height = Math.round(height * scale);
    context.drawImage(
      video,
      (videoWidth - width) / 2,
      (videoHeight - height) / 2,
      width,
      height,
      0,
      0,
      canvas.width,
      canvas.height
    );
    return readQR(context.getImageData(0, 0, canvas.width, canvas.height));
  };
}

/**
 * Reads QR codes with the platform detector. Without one, or after it fails, it uses jsQR and
 * alternates the whole frame with a center crop, which keeps the detail of small or distant codes.
 */
export async function createFrameReader(): Promise<FrameReader> {
  let detector = await createNativeDetector();
  let readCanvas: ReturnType<typeof createCanvasReader> | undefined;
  return async (video) => {
    if (detector) {
      try {
        return (await detector.detect(video)).map(({ rawValue }) => rawValue);
      } catch {
        detector = undefined;
      }
    }
    readCanvas ??= createCanvasReader();
    const text = readCanvas(video);
    return text ? [text] : [];
  };
}

/**
 * Shows the rear camera in `video` and returns the first code that `parse` accepts, or undefined
 * after `signal` aborts. The camera is off when it settles, and as soon as `signal` aborts.
 */
export async function scanCamera<T>(
  video: HTMLVideoElement,
  signal: AbortSignal,
  parse: (text: string) => T | undefined
): Promise<T | undefined> {
  const { mediaDevices } = navigator as { readonly mediaDevices?: MediaDevices };
  if (!mediaDevices) throw new Error("Camera API unavailable.");
  const stream = await mediaDevices.getUserMedia({
    video: { facingMode: { ideal: "environment" }, width: { ideal: 1280 }, height: { ideal: 720 } },
    audio: false
  });
  const tracks = stream.getTracks();
  const release = () => {
    for (const track of tracks) track.stop();
    video.srcObject = null;
  };
  signal.addEventListener("abort", release, { once: true });
  try {
    if (signal.aborted) return;
    video.srcObject = stream;
    void video.play().catch(() => undefined);
    const readFrame = await createFrameReader();
    while (!signal.aborted) {
      if (tracks.some((track) => track.readyState === "ended"))
        throw new DOMException("The camera stopped.", "NotReadableError");
      if (video.readyState >= 2 && video.videoWidth > 0) {
        const texts = await readFrame(video);
        if (signal.aborted) return;
        for (const text of texts) {
          const value = parse(text);
          if (value !== undefined) return value;
        }
      }
      await new Promise((resolve) => setTimeout(resolve, SCAN_INTERVAL_MS));
    }
    return;
  } finally {
    signal.removeEventListener("abort", release);
    release();
  }
}
