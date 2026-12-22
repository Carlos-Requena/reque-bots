import { Children, isValidElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import {
  InferenceHookWithSecretSchema,
  RoutineTriggerWithSecretSchema,
  TodaySnapshotSchema,
  type PageBlock
} from "@requena-bots/shared";
import { Outcome, SecretBanner, TokenNotice } from "./Controls.js";
import { sampleConversation } from "./conversation.js";
import { PasswordField, takePassword } from "./Plugins.js";
import { BlockView, buildBlock, commentRequest, correlation } from "./Pages.js";
import { daemonClient, localDaemon, tokenPrompt } from "./daemonClient.js";
import { previewControls, previewToday } from "./previewControls.js";

function buttonAction(node: ReactNode): (() => void) | undefined {
  for (const item of Children.toArray(node)) {
    if (!isValidElement<{ children?: ReactNode; onClick?: () => void }>(item)) continue;
    if (item.type === "button") return item.props.onClick;
    const action = buttonAction(item.props.children);
    if (action) return action;
  }
}

describe("governed controls", () => {
  it.each(["stopped", "decided"] as const)("only clears and resumes an allowed action after a decision (%s)", async (result) => {
    const { approval } = sampleConversation();
    const decide = vi.fn(async () => result);
    const clear = vi.fn();
    const resume = vi.fn(async () => undefined);
    const api = previewControls();
    const card = Outcome({
      outcome: { status: "approval_required", approval, toolClass: "write" },
      w: { api: daemonClient(localDaemon), deciding: false, decide },
      run: async (task) => { await task?.(api); return true; },
      clear, resume
    });
    await buttonAction(card)?.();
    expect(decide).toHaveBeenCalledWith(approval, "allow_once");
    expect(clear).toHaveBeenCalledTimes(result === "decided" ? 1 : 0);
    expect(resume).toHaveBeenCalledTimes(result === "decided" ? 1 : 0);
    if (result === "decided") expect(resume).toHaveBeenCalledWith(api);
  });
  it("offers a one-click Settings prompt without a loading spinner", () => {
    const settings = vi.fn();
    const notice = TokenNotice({ settings });
    expect(renderToStaticMarkup(notice)).toContain(tokenPrompt);
    buttonAction(notice)?.();
    expect(settings).toHaveBeenCalledOnce();
  });
  it("clears the uncontrolled password synchronously on add and rotate, even on invalid input", async () => {
    const markup = renderToStaticMarkup(<PasswordField />);
    expect(markup).toContain('type="password"');
    expect(markup).not.toMatch(/ (name|value)=/);
    const api = previewControls();
    const field = { value: "test-value-1234" };
    const creation = api.createSecret({
      value: takePassword(field),
      name: "Preview card",
      allowedHosts: ["app.example.org"]
    });
    expect(field.value).toBe("");
    const card = await creation;
    field.value = "new-test-value";
    const rotation = api.rotateSecret(card.id, { value: takePassword(field) });
    expect(field.value).toBe("");
    await rotation;
    expect(JSON.stringify(await api.vaultSecrets())).not.toContain("test-value");
    field.value = "bad";
    await expect(
      api.createSecret({ name: "Rechazada", value: takePassword(field), allowedHosts: [] })
    ).rejects.toThrow();
    expect(field.value).toBe("");
  });
  it("removes one-time hook and webhook values on dismiss and keeps them out of list records", async () => {
    const api = previewControls();
    const { signingSecret } = InferenceHookWithSecretSchema.parse(await api.rotateHook("review"));
    const { webhookSecret } = RoutineTriggerWithSecretSchema.parse(
      await api.addTrigger("azusa", { kind: "webhook" })
    );
    if (!webhookSecret) throw new Error("Missing test webhook secret");
    const records = JSON.stringify([await api.hooks(), await api.routines()]);
    for (const secret of [signingSecret, webhookSecret]) {
      let state = secret;
      const view = SecretBanner({
        value: state,
        change: (value) => {
          state = value;
        }
      });
      expect(renderToStaticMarkup(view)).toContain(secret);
      buttonAction(view)?.();
      expect(state).toBe("");
      expect(records).not.toContain(secret);
    }
  });
});

describe("native dashboard", () => {
  it("escapes untrusted text in every block without fetching remote assets", () => {
    const payload = '<img src="https://invalid.example" onerror="bad()"><script>bad()</script>';
    const blocks: PageBlock[] = [
      { kind: "metric", id: "a", label: "Views", value: payload },
      { kind: "chart", id: "e", chartType: "donut", series: [{ label: payload, value: 0 }] },
      { kind: "checklist", id: "f", items: [{ text: "Cosa", done: false, note: payload, id: "one" }] },
      { kind: "tabs", id: "g", tabs: [{ label: "Tab", id: "one", summary: payload }] },
      {
        kind: "markdown",
        id: "b",
        markdown: "Summary\n- " + payload + "\n![image](https://invalid.example)"
      },
      { kind: "table", id: "c", columns: ["Título"], rows: [[payload]] },
      {
        kind: "action_button",
        id: "d",
        label: payload,
        action: { kind: "run_routine", routineId: "azusa" }
      }
    ];
    const html = renderToStaticMarkup(
      <>
        {blocks.map((block) => (
          <BlockView key={block.id} block={block} trigger={vi.fn()} />
        ))}
      </>
    );
    expect(html).toContain("<li>");
    expect(html).toContain("<table>");
    expect(html).toMatch(/aria-label="[^"]*&lt;script&gt;[^"]*, 0, 0%"/);
    expect(html.match(/&lt;script&gt;/g)).toHaveLength(9);
    expect(html).not.toMatch(/NaN|Infinity/);
    expect(html).not.toMatch(/<(img|script|iframe|a)\b/);
  });
  it("surgically replaces the commented metric and leaves all other blocks intact", async () => {
    const api = previewControls();
    const page = await api.page("azusa");
    const form = new FormData();
    for (const [key, val] of Object.entries({
      comment: "Correct count",
      edit: "on",
      replieskind: "metric",
      replieslabel: "Respuestas",
      repliesvalue: "56",
      repliestone: "positive"
    }))
      form.set(key, val);
    const input = commentRequest(form, "replies", { routines: [], tools: [] });
    const result = await api.commentBlock(page.id, "replies", input);
    expect(result.version).toBe(page.version + 1);
    expect(result.comments.at(-1)).toMatchObject({ comment: "Correct count", replacedBlock: true });
    expect(result.blocks[0]).toMatchObject({ id: "replies", value: "56" });
    expect(result.blocks.slice(1)).toEqual(page.blocks.slice(1));
    form.delete("edit");
    expect(commentRequest(form, "replies", { routines: [], tools: [] }).updatedBlock).toBeUndefined();
  });
  it("validates table dimensions and rejects markup during block creation", () => {
    const data = new FormData();
    data.set("xkind", "table");
    data.set("xcolumns", "A | B");
    data.set("xrows", "1");
    const targets = { routines: [], tools: [] };
    expect(() => buildBlock(data, "x", targets)).toThrow(/celda por columna/);
    data.set("xrows", "1 | 2");
    expect(buildBlock(data, "x", targets)).toMatchObject({ rows: [["1", "2"]] });
    data.set("xkind", "markdown");
    data.set("xbody", "<iframe>");
    expect(() => buildBlock(data, "x", targets)).toThrow();
  });
  it("dispatches a native action only on click and preserves MCP correlation IDs", async () => {
    const api = previewControls();
    const page = await api.page("azusa");
    const block = page.blocks.find((b) => b.kind === "action_button");
    if (!block) throw new Error("Missing button");
    const trigger = vi.fn(() => api.triggerBlock(page.id, block.id));
    const view = BlockView({ block, trigger });
    expect(trigger).not.toHaveBeenCalled();
    buttonAction(view)?.();
    expect(trigger).toHaveBeenCalledOnce();
    await expect(trigger.mock.results[0]?.value).resolves.toMatchObject({
      kind: "run_routine",
      run: { origin: "page" }
    });
    const result = await api.triggerBlock(page.id, "news");
    if (result.kind !== "invoke_mcp") throw new Error("Missing MCP response");
    expect(correlation(result)).toEqual({
      sessionId: result.sessionId,
      turnId: result.turnId,
      toolCallId: result.toolCallId
    });
  });
});

it("keeps Mihari drafts separate from saved preview routines and hashes edited source", async () => {
  const api = previewControls();
  const draft = await api.compileRoutineCode("azusa", { language: "python" });
  expect((await api.routines("azusa"))[0]?.codeScript).toBeUndefined();
  const saved = await api.patchRoutine("azusa", {
    executionMode: "code",
    codeScript: { language: draft.language, source: draft.source, synthesizeOutput: true }
  });
  expect(saved.codeScript).toMatchObject({ scriptHash: draft.scriptHash, synthesizeOutput: true });
  const edited = await api.patchRoutine("azusa", {
    codeScript: { language: "python", source: "print(42)" }
  });
  expect(edited.codeScript?.scriptHash).not.toBe(draft.scriptHash);
});

it("preserves checklist and tab identities through surgical edits and validates chart data", () => {
  const targets = { routines: [], tools: [] };
  const data = new FormData();
  for (const [name, value] of Object.entries({
    edit: "on", comment: "Revised", xkind: "checklist", xentries: "1", xentries1id: "saved",
    xentries1text: "Map", xentries1note: "Trail", xentries1done: "on"
  })) data.set(name, value);
  expect(commentRequest(data, "x", targets).updatedBlock).toMatchObject({
    kind: "checklist", items: [{ id: "saved", text: "Map", note: "Trail", done: true }]
  });
  data.set("xkind", "tabs");
  data.set("xentries1label", "North");
  data.set("xentries1rows", "a");
  data.set("xentries1rowsalabel", "Start");
  data.set("xentries1rowsavalue", "Gate");
  expect(commentRequest(data, "x", targets).updatedBlock).toMatchObject({
    kind: "tabs", tabs: [{ id: "saved", label: "North", rows: [{ label: "Start", value: "Gate" }] }]
  });
  data.set("xkind", "chart");
  data.set("xchartType", "line");
  data.set("xentries1value", "-2.5");
  data.set("xentries1tone", "warning");
  data.set("xunit", "km");
  expect(buildBlock(data, "x", targets)).toMatchObject({
    kind: "chart", chartType: "line", unit: "km", series: [{ label: "North", value: -2.5, tone: "warning" }]
  });
  data.set("xentries1value", "Infinity");
  expect(() => buildBlock(data, "x", targets)).toThrow();
});

it("keeps preview pins and completed items in the same in-memory workspace", async () => {
  const api = previewControls();
  const page = await api.createPage({
    botId: "azusa", title: "En tu Mac", icon: "list",
    blocks: [{ kind: "checklist", id: "b", items: [{ id: "i", text: "Finish", done: false }] }]
  });
  expect((await previewToday(api)).activeChecklists).toHaveLength(2);
  await api.patchPage(page.id, { pinnedToToday: true, icon: null });
  await api.togglePageChecklist(page.id, { blockId: "b", itemId: "i", done: true });
  const snapshot = TodaySnapshotSchema.parse(await previewToday(api));
  expect(snapshot.activeChecklists[0]?.doneCount).toBe(1);
  expect(snapshot.pinnedPages[0]?.id).toBe(page.id);
  await api.patchPage(page.id, { pinnedToToday: false });
  expect((await previewToday(api)).activeChecklists).toHaveLength(1);
  expect((await previewToday(previewControls())).pinnedPages.map((p) => p.title)).toEqual(["Te necesita"]);
});

it("renders completed checklist items as plain text beside a checked box", () => {
  const html = renderToStaticMarkup(<BlockView block={{
    kind: "checklist", id: "b", items: [
      { id: "a", text: "Revisar la web", done: true }, { id: "b", text: "Actualizar las preguntas de envíos", done: false }
    ]
  }} toggle={vi.fn()} />);
  expect(html).not.toMatch(/<(s|del|strike)[ >]/);
  expect(html).toContain("<span>Revisar la web</span>");
  expect(html).toMatch(/<input[^>]*aria-label="Revisar la web"[^>]*checked=""/);
  expect(html).not.toMatch(/<input[^>]*aria-label="Actualizar las preguntas de envíos"[^>]*checked=""/);
  expect(html.match(/<path /g)).toHaveLength(2);
});

it("round-trips combo fields and action descriptions through validated panel edits", () => {
  const targets = { routines: [], tools: [] };
  const data = new FormData();
  for (const [name, value] of Object.entries({
    comment: "Compare replies", edit: "on", xkind: "chart", xchartType: "combo", xentries: "1",
    xprimaryLabel: "Sent", xsecondaryLabel: "Received", xentries1label: "Lun", xentries1value: "4",
    xentries1secondaryValue: "0", xentries1secondaryTone: "warning", xentries1secondaryPoint: "Monday"
  })) data.set(name, value);
  expect(commentRequest(data, "x", targets).updatedBlock).toMatchObject({
    kind: "chart", chartType: "combo", primaryLabel: "Sent", secondaryLabel: "Received",
    series: [{ label: "Lun", value: 4 }], secondarySeries: [{ label: "Monday", value: 0, tone: "warning" }]
  });
  data.delete("xentries1secondaryValue");
  expect(() => buildBlock(data, "x", targets)).toThrow();
  data.set("xkind", "action_button");
  data.set("xaction", "run_routine");
  data.set("xroutine", "digest");
  data.set("xlabel", "Hacer");
  data.set("xdescription", "Review coverage");
  expect(buildBlock(data, "x", targets)).toMatchObject({ description: "Review coverage" });
  data.set("xdescription", "<script>");
  expect(() => buildBlock(data, "x", targets)).toThrow();
});
