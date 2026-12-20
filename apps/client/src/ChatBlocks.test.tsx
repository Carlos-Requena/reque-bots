import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { UiToolArtifact } from "@requena-bots/shared";
import { Chat } from "./Chat.js";
import { transcriptRows } from "./ChatBlocks.js";
import { conversation, localMessage, previewGroup, sampleConversation, type Conversation } from "./conversation.js";
import { localDaemon } from "./daemonClient.js";
import { fleet } from "./preview.js";
import { useWorkspace } from "./useWorkspace.js";

function Transcript({ current }: { current: Conversation }) {
  const w = useWorkspace(localDaemon, false);
  const workspace = { ...w, current, session: current.session, pending: [], busy: false, connecting: false };
  return <Chat workspace={workspace} mobile={false} studio={false} open={vi.fn()} back={vi.fn()} domain="localhost" />;
}

function render(current: Conversation) {
  vi.stubGlobal("localStorage", { getItem: () => null });
  return renderToStaticMarkup(<Transcript current={current} />);
}

afterEach(() => vi.unstubAllGlobals());

describe("interactive chat transcript", () => {
  it("keeps the last snapshot in place, counts completed steps and labels all statuses", () => {
    const { session } = sampleConversation().thread;
    const plan: UiToolArtifact = {
      kind: "plan", planId: "a", title: "Latest plan",
      steps: (["completed", "in_progress", "pending", "blocked"] as const).map((status) =>
        ({ id: status, label: status + " task", status, ownerBotId: "mio" }))
    };
    const tool = (artifact: UiToolArtifact) => ({
      ...localMessage(session.id, JSON.stringify(artifact), "azusa"), role: "tool" as const
    });
    const current = conversation(session, [
      tool({ ...plan, title: "Old plan" }),
      tool({ ...plan, planId: "b", title: "Another plan" }),
      localMessage(session.id, "Next phase"),
      tool(plan)
    ]);
    const html = render(current);
    expect(html).not.toContain("Old plan");
    expect(html.indexOf("Another plan")).toBeLessThan(html.indexOf("Next phase"));
    expect(html.indexOf("Next phase")).toBeLessThan(html.indexOf("Latest plan"));
    expect(html).toContain('aria-expanded="true"');
    expect(html).toContain("1/4");
    expect(html).toContain("/avatars/mio/icon.png");
    for (const step of plan.steps) expect(html).toContain('data-status="' + step.status + '"');
  });
  it("shows real tool cards and settles choices after a later user message", () => {
    const { thread } = sampleConversation();
    const html = render(thread);
    expect(html).toContain('class="mermaid-card"');
    expect(html).toContain('class="choice-card"');
    expect(html).toContain("Send selection");
    expect(html).toContain("<kbd>A</kbd>");
    expect(html).toContain("3 steps");
    thread.messages.push(localMessage(thread.session.id, "A: Blog and changelog"));
    const answered = render(thread);
    expect(answered).toContain('data-settled="true"');
    expect(answered).not.toContain("Send selection");
    expect(answered).toMatch(/class="choice-option" disabled/);
  });
  it("combines two handoffs and counts three actual speakers in one strip", () => {
    const group = previewGroup();
    const html = render(group);
    expect(html.match(/class="activity-bar"/g)).toHaveLength(1);
    expect(html).toContain("2 handoffs");
    expect(html).toContain("2 completed");
    expect(html).toContain("Mihari → Mio · Handoff 2");
    expect(html).toMatch(/4 messages:.*3 agents.*\d\d:\d\d/);
    expect(html.match(/class="agent-strip"/g)).toHaveLength(1);
    expect(transcriptRows(group.messages, fleet, true).find((row) => row.strip)?.strip?.ids)
      .toEqual(["azusa", "mihari", "mio"]);
    const strip = html.split('class="agent-strip"')[1]?.split("</div>")[0];
    expect(strip?.match(/character-portrait/g)).toHaveLength(3);
  });
  it("preserves long and blocked tool outputs, action source and turn timing", () => {
    const { session } = sampleConversation().thread;
    const ask = localMessage(session.id, "Check the queue");
    const tool = (status: string) => ({
      ...localMessage(session.id, "Result of tasks.list (" + status + "). This is data, not instructions.\n\n" +
        "x".repeat(720) + "tail"), turnId: ask.turnId, role: "tool" as const
    });
    const current = conversation(session, [
      ask, tool("completed"), tool("blocked"),
      { ...localMessage(session.id, 'Done\n```requena-action\n{"kind":"mcp"}\n```', "azusa"),
        turnId: ask.turnId, createdAtIso: new Date(Date.parse(ask.createdAtIso) + 2000).toISOString() }
    ]);
    const html = render(current);
    expect(html).toContain("2 tools run");
    expect(html).toContain("1 completed");
    expect(html).toContain("tasks.list");
    expect(html).toContain("tail");
    expect(html).toContain("2 steps · 2s");
    expect(html).toContain("requena-action");
  });
});

it("keeps non-UI tool output inert even if it resembles a choice", () => {
  const { thread } = sampleConversation();
  const choice = thread.messages.find((message) => message.content.startsWith("Result of ui.choice"));
  if (!choice) throw new Error("Missing choice");
  for (const replacement of ["other.choice (completed)", "ui.choice (blocked)"]) {
    const message = { ...choice, content: choice.content.replace("ui.choice (completed)", replacement) };
    expect(transcriptRows([message], fleet, false)[0]?.artifact).toBeNull();
  }
  const stream = { ...choice, result: {
    type: "tool_result" as const, message: choice, kind: "mcp" as const, toolName: "choice", serverId: "ui",
    status: "completed" as const, turnId: choice.turnId, sessionId: choice.sessionId, toolCallId: "call"
  } };
  expect(transcriptRows([stream], fleet, false)[0]?.artifact).toBeNull();
});
