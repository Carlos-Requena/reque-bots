import { expect, it } from "vitest";
import { MAX_ATTACHMENT_BYTES, MAX_TOTAL_ATTACHMENT_BYTES } from "@requena-bots/shared";
import { encodeFiles, validateFiles } from "./attachments.js";

it("encodes binary files across chunk boundaries and resolves missing Markdown types", async () => {
  const bytes = new Uint8Array(65537).fill(255);
  const [image, note] = await encodeFiles([
    new File([bytes], "a.png", { type: "image/png" }), new File(["abc"], "a.md")
  ]);
  expect(atob(image?.dataBase64 ?? "")).toEqual("ÿ".repeat(bytes.length));
  expect(note).toEqual({ name: "a.md", mimeType: "text/markdown", dataBase64: "YWJj" });
});

it("accepts exactly 16 MiB and rejects an extra byte before encoding", async () => {
  const first = new File([new Uint8Array(MAX_ATTACHMENT_BYTES)], "first.pdf");
  const second = new File([new Uint8Array(MAX_TOTAL_ATTACHMENT_BYTES - first.size)], "second.pdf");
  expect(validateFiles([first, second])).toHaveLength(2);
  await expect(encodeFiles([first, second, new File(["x"], "extra.txt")])).rejects.toThrow("16 MiB");
});

it("validates the entire selection before reading and accepts the exact size and count limits", () => {
  const file = new File(["abc"], "note.txt");
  const big = new File([new Uint8Array(MAX_ATTACHMENT_BYTES)], "document.pdf");
  expect(validateFiles([file, file, file, big])).toHaveLength(4);
  expect(() => validateFiles([file, file, file, file, file])).toThrow("4 archivos");
  expect(() => validateFiles([new File([big, "x"], "large.pdf")])).toThrow("10 MiB");
  expect(() => validateFiles([new File([], "empty.txt")])).toThrow("algo dentro");
  expect(() => validateFiles([new File(["x"], "../bad.txt")])).toThrow("nombre del archivo");
  expect(() => validateFiles([new File(["x"], "bad.svg", { type: "image/svg+xml" })])).toThrow("Elige una imagen");
});
