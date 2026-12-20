import { tmpdir } from "node:os";
import {
  EffortSchema,
  QuotaWindowSchema,
  SubscriptionSnapshotSchema,
  type SubscriptionSnapshot
} from "@requena-bots/shared";
import { getObject, isJsonObject, type ResolvedCliOptions } from "./cli-turn.js";

const requests = [
  {
    id: 1,
    method: "initialize",
    params: { clientInfo: { name: "requena_bots", title: "Requena Bots", version: "1.0.0" } }
  },
  { method: "initialized" },
  { id: 2, method: "account/rateLimits/read", params: {} },
  { id: 3, method: "model/list", params: {} }
]
  .map((request) => JSON.stringify(request) + "\n")
  .join("");

export async function readCodexSubscription(options: ResolvedCliOptions): Promise<SubscriptionSnapshot> {
  const snapshot: SubscriptionSnapshot = { models: [], windows: [], checkedAt: Date.now() };
  const seen = new Set<number>();
  let buffer = "";
  let size = 0;
  try {
    for await (const event of options.runner.run({
      command: options.command,
      args: ["app-server", "--stdio"],
      stdin: requests,
      keepStdinOpen: true,
      workingDirectory: tmpdir(),
      timeoutMs: 8500
    })) {
      if (event.type === "exit") break;
      size += event.text.length;
      if (size > 2_000_000) break;
      if (event.type !== "stdout") continue;
      buffer += event.text;
      const lines = buffer.split("\n");
      buffer = lines.pop() ?? "";
      for (const line of lines) {
        const message: unknown = JSON.parse(line);
        if (!isJsonObject(message)) continue;
        const id = message["id"];
        if ((id !== 2 && id !== 3) || seen.has(id)) continue;
        seen.add(id);
        const result = getObject(message, "result");
        if (id === 2) {
          const limits = getObject(result, "rateLimits");
          for (const key of ["primary", "secondary"]) {
            const window = getObject(limits, key);
            const used = window["usedPercent"];
            if (typeof used !== "number") continue;
            const parsed = QuotaWindowSchema.safeParse({
              minutes: window["windowDurationMins"],
              remaining: 100 - used,
              resetsAt: window["resetsAt"]
            });
            if (parsed.success && parsed.data.resetsAt * 1000 > Date.now())
              snapshot.windows.push(parsed.data);
          }
        } else if (Array.isArray(result["data"])) {
          for (const entry of result["data"].slice(0, 150)) {
            if (!isJsonObject(entry) || entry["hidden"] === true) continue;
            const efforts = entry["supportedReasoningEfforts"];
            const parsed = SubscriptionSnapshotSchema.shape.models.element.safeParse({
              id: entry["model"],
              efforts: Array.isArray(efforts)
                ? efforts.flatMap((item) => {
                    const found = EffortSchema.safeParse(isJsonObject(item) && item["reasoningEffort"]);
                    return found.success ? [found.data] : [];
                  })
                : []
            });
            if (parsed.success) snapshot.models.push(parsed.data);
          }
        }
      }
      if (seen.size === 2) break;
    }
  } catch {
    return snapshot;
  }
  return snapshot;
}

export function cachedSnapshot(read: () => Promise<SubscriptionSnapshot>) {
  let last: Promise<SubscriptionSnapshot> | undefined;
  let expires = 0;
  return () => {
    if (!last || Date.now() >= expires) {
      expires = Date.now() + 15_000;
      last = read();
    }
    return last;
  };
}
