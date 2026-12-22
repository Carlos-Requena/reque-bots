import {
  AttachmentMimeTypeSchema, AttachmentNameSchema, MAX_ATTACHMENT_BYTES, MAX_ATTACHMENTS_PER_MESSAGE,
  MAX_TOTAL_ATTACHMENT_BYTES, type AttachmentInput, type MessageAttachment
} from "@requena-bots/shared";

export const fileTypes = "image/png,image/jpeg,image/webp,application/pdf,.txt,.md,.csv,text/csv";

function metadata(file: File) {
  const name = AttachmentNameSchema.safeParse(file.name);
  if (!name.success) throw new Error("El nombre del archivo es raro o pasa de 120 letras.");
  if (!file.size || file.size > MAX_ATTACHMENT_BYTES) throw new Error("Elige archivos con algo dentro y de hasta 10 MiB.");
  const extension = name.data.split(".").pop()?.toLowerCase();
  const formats: Record<string, string> = {
    png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp",
    pdf: "application/pdf", md: "text/markdown", txt: "text/plain", csv: "text/plain"
  };
  const mime = AttachmentMimeTypeSchema.safeParse(
    file.type && file.type !== "text/x-markdown" && extension !== "csv" ? file.type : formats[extension ?? ""]
  );
  if (!mime.success) throw new Error("Elige una imagen, un PDF, un TXT, un CSV o un Markdown.");
  return { name: name.data, mimeType: mime.data };
}

export function validateFiles(files: File[]) {
  if (files.length > MAX_ATTACHMENTS_PER_MESSAGE) throw new Error("Caben hasta 4 archivos por mensaje.");
  const info = files.map(metadata);
  if (files.reduce((sum, file) => sum + file.size, 0) > MAX_TOTAL_ATTACHMENT_BYTES)
    throw new Error("Entre todos no pueden pasar de 16 MiB.");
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
