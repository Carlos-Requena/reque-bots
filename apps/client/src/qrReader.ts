import jsQR from "jsqr";

export function readQR(pixels: ImageData): string {
  const decode: unknown = jsQR;
  if (typeof decode !== "function") throw new Error("QR reader unavailable.");
  const result: unknown = decode(pixels.data, pixels.width, pixels.height);
  return result && typeof result === "object" && "data" in result && typeof result.data === "string"
    ? result.data
    : "";
}
