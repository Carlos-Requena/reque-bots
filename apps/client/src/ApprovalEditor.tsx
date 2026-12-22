import type { PendingApprovalRecord } from "@requena-bots/shared";
import { isObject } from "./ApprovalPreview.js";
import { fieldLabel } from "./labels.js";

type Path = readonly (string | number)[];
type Leaf = string | number | boolean | readonly string[];

export interface EditableField {
  readonly path: Path;
  readonly label: string;
  readonly value: Leaf;
}

const MAIL_LABELS: Readonly<Record<string, string>> = {
  to: "Para", recipient_email: "Para", cc: "Copia", bcc: "Copia oculta", subject: "Asunto", body: "Mensaje", instructions: "Qué hará", time: "Hora"
};
const FIXED = new Set(["tool_slug", "timeZone", "repeat", "reads", "days", "date"]);
const MAX_DEPTH = 6;

function labelOf(path: Path) {
  const key = path.findLast((part) => typeof part === "string") ?? "";
  return MAIL_LABELS[key] ?? fieldLabel(key) ?? key.replaceAll("_", " ").replace(/^./, (c) => c.toUpperCase());
}

const isTextList = (value: unknown): value is string[] => Array.isArray(value) && value.length > 0 && value.every((item) => typeof item === "string");

/** The values that the owner can change by hand. What names the tool or its target is never one of them. */
export function editableFields(value: unknown, path: Path = []): readonly EditableField[] {
  if (path.length > MAX_DEPTH) return [];
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean" || isTextList(value))
    return [{ path, label: labelOf(path), value }];
  if (Array.isArray(value)) return value.flatMap((item, index) => editableFields(item, [...path, index]));
  if (!isObject(value)) return [];
  return Object.entries(value).flatMap(([key, item]) => FIXED.has(key) ? [] : editableFields(item, [...path, key]));
}

function place(value: unknown, path: Path, leaf: Leaf): unknown {
  const [key, ...rest] = path;
  if (key === undefined) return leaf;
  if (Array.isArray(value)) return value.map((item: unknown, index) => index === key ? place(item, rest, leaf) : item);
  return isObject(value) ? { ...value, [key]: place(value[key], rest, leaf) } : value;
}

/** What an approval lets the owner rewrite, or nothing if it has to be allowed or denied as it is. */
export function editableData(record: PendingApprovalRecord): Record<string, unknown> | undefined {
  const { arguments: args } = record.parameters;
  const data = record.actionKey === "routine.create" ? record.parameters :
    record.actionKey.startsWith("mcp.") && isObject(args) ? args : undefined;
  return data && editableFields(data).length ? data : undefined;
}

function read(written: string, before: Leaf): Leaf {
  if (typeof before === "number") {
    const number = Number(written.replace(",", "."));
    if (!written.trim() || Number.isNaN(number)) throw new Error("Ahí va un número.");
    return number;
  }
  if (Array.isArray(before)) return written.split("\n").map((line) => line.trim()).filter(Boolean);
  return written;
}

/** The data with what the owner wrote in the form, or the same object if nothing changed. */
export function applyEdits(data: Record<string, unknown>, form: FormData): Record<string, unknown> {
  let next: unknown = data;
  editableFields(data).forEach(({ path, value }, index) => {
    const written = form.get("field" + index);
    const leaf = typeof value === "boolean" ? written !== null : read(typeof written === "string" ? written.replaceAll("\r\n", "\n") : "", value);
    if (JSON.stringify(leaf) !== JSON.stringify(value)) next = place(next, path, leaf);
  });
  return isObject(next) ? next : data;
}

export function ApprovalFields({ data }: { data: Record<string, unknown> }) {
  return editableFields(data).map(({ path, label, value }, index) => {
    const name = "field" + index;
    if (typeof value === "boolean") return <label key={path.join(".")} className="switch">{label}<input type="checkbox" name={name} defaultChecked={value} /></label>;
    const text = Array.isArray(value) ? value.join("\n") : String(value);
    const isLong = Array.isArray(value) || text.length > 60 || text.includes("\n") || /^(?:body|instructions|text|content|description|message)$/.test(String(path.at(-1)));
    return (
      <label key={path.join(".")}>{label}
        {isLong ? <textarea name={name} defaultValue={text} rows={Math.min(9, Math.max(2, Math.ceil(text.length / 38) + text.split("\n").length - 1))} /> :
          <input name={name} defaultValue={text} type={path.at(-1) === "time" ? "time" : "text"} inputMode={typeof value === "number" ? "decimal" : undefined} />}
      </label>
    );
  });
}
