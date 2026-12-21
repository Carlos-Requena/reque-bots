import {
  AttachmentMimeTypeSchema, AttachmentNameSchema, MAX_ATTACHMENT_BYTES, MAX_ATTACHMENTS_PER_MESSAGE,
  MAX_TOTAL_ATTACHMENT_BYTES, type AttachmentInput, type MessageAttachment
} from "@requena-bots/shared";

export const fileTypes = "image/png,image/jpeg,image/webp,application/pdf,.txt,.md";

function metadata(file: File) {
  const name = AttachmentNameSchema.safeParse(file.name);
  if (!name.success) throw new Error("Use a simple filename of up to 120 characters.");
  if (!file.size || file.size > MAX_ATTACHMENT_BYTES) throw new Error("Choose non-empty files up to 10 MiB each.");
  const extension = name.data.split(".").pop()?.toLowerCase();
  const formats: Record<string, string> = {
    png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp",
    pdf: "application/pdf", md: "text/markdown", txt: "text/plain"
  };
  const mime = AttachmentMimeTypeSchema.safeParse(
    file.type && file.type !== "text/x-markdown" ? file.type : formats[extension ?? ""]
  );
  if (!mime.success) throw new Error("Choose a PNG, JPEG, WebP, PDF, TXT or Markdown file.");
  return { name: name.data, mimeType: mime.data };
}

export function validateFiles(files: File[]) {
  if (files.length > MAX_ATTACHMENTS_PER_MESSAGE) throw new Error("Attach up to 4 files per message.");
  const info = files.map(metadata);
  if (files.reduce((sum, file) => sum + file.size, 0) > MAX_TOTAL_ATTACHMENT_BYTES)
    throw new Error("Keep all attachments together at or below 16 MiB.");
  return info;
}

export async function encodeFiles(files: File[]): Promise<AttachmentInput[]> {
  const info = validateFiles(files);
  return Promise.all(files.map(async (file, index) => {
    const bytes = new Uint8Array(await file.arrayBuffer());
    const chunks: string[] = [];
    for (let i = 0; i < bytes.length; i += 24576)
      chunks.push(btoa(String.fromCharCode(...bytes.subarray(i, i + 24576))));
    return { ...(info[index] ?? metadata(file)), dataBase64: chunks.join("") };
  }));
}

export async function previewAttachment(file: File): Promise<MessageAttachment> {
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", await file.arrayBuffer()));
  return {
    ...metadata(file), id: crypto.randomUUID(), sizeBytes: file.size,
    sha256: Array.from(hash, (byte) => byte.toString(16).padStart(2, "0")).join("")
  };
}
