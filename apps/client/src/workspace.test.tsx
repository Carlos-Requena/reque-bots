import { resolveVideoCharacter } from "./avatar/characterSchedule.js";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { Approval, Chat } from "./Chat.js";
import { NewGroup } from "./Groups.js";
import { groupRequest, localSession, previewGroup, sampleConversation } from "./conversation.js";
import { Settings } from "./Inspectors.js";
import { Studio } from "./Studio.js";
import { localDaemon } from "./daemonClient.js";
import { avatarStyles, controls, type Model } from "./preferences.js";
import { latest, useWorkspace } from "./useWorkspace.js";

function Surface({
  panel
}: {
  panel: "create" | "customize" | "chat" | "settings" | "group" | "newGroup" | "approval";
}) {
  const preview = useWorkspace(localDaemon, false);
  const workspace = { ...preview, connecting: false, busy: true, stop: vi.fn(), mood: "thinking" as const };
  if (panel === "newGroup") return <NewGroup workspace={workspace} done={vi.fn()} />;
  if (panel === "approval")
    return (
      <Approval record={{ ...sampleConversation().approval, isGroupChat: true }} workspace={workspace} />
    );
  if (panel === "group") {
    const current = previewGroup();
    return (
      <Chat
        workspace={{ ...workspace, current, session: current.session, pending: [], mood: "idle" }}
        mobile
        studio={false}
        open={vi.fn()}
        domain="localhost"
      />
    );
  }
  if (panel === "chat")
    return (
      <Chat workspace={workspace} mobile studio={false} open={vi.fn()} domain="localhost" />
    );
  if (panel === "settings")
    return (
      <Settings
        workspace={workspace}
        connection={localDaemon}
        remember={false}
        connect={vi.fn()}
        theme="Light"
        setTheme={vi.fn()}
      />
    );
  return <Studio workspace={workspace} creating={panel === "create"} paused />;
}

describe("workspace controls", () => {
  function render(panel: Parameters<typeof Surface>[0]["panel"], model?: Model) {
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => (key.startsWith("requena.model.") ? (model ?? null) : null)
    });
    try {
      return renderToStaticMarkup(<Surface panel={panel} />);
    } finally {
      vi.unstubAllGlobals();
    }
  }

  it.each(["proactivity", "routine", "page"] as const)(
    "skips newer %s sessions in direct chat",
    (sessionKind) => {
      const chat = localSession("azusa", "Routine: Planning");
      const automation = { ...localSession("azusa", "Planning"), sessionKind };
      const sessions = [automation, previewGroup().session, localSession("mihari", "Notes")];
      expect(latest(sessions, "azusa")).toBeUndefined();
      expect(latest([...sessions, chat], "azusa")).toBe(chat);
    }
  );
  it("limits group creation to two through six unique participants", () => {
    const ids = ["azusa", "mihari", "custom-one", "mio", "custom-two", "extra", "seventh"];
    for (let n = 2; n <= 6; n++)
      expect(groupRequest(ids.slice(0, n), " Team ")).toMatchObject({ title: "Team", isGroupChat: true });
    for (const invalid of [[], ["a"], ["a", "a"], ids]) expect(() => groupRequest(invalid, "")).toThrow();
    expect(groupRequest(ids.slice(0, 2), "  ").title).toBeUndefined();
    const form = render("newGroup");
    expect(form.match(/type="checkbox"/g)).toHaveLength(3);
    expect(form).toMatch(/disabled=""[^>]*>Create group/);
  });
  it("renders group mentions, three speaking avatars and persisted handoffs", () => {
    const markup = render("group");
    expect(markup).toContain("Launch room");
    expect(markup.match(/class="speaker"/g)).toHaveLength(3);
    expect(markup).toContain("Azusa → Mihari · Handoff 1");
    expect(markup).toContain("@Mio");
    expect(render("approval")).not.toContain(">Always allow</button>");
  });
  it.each(["create", "customize"] as const)("offers all fifteen SVG avatars in %s", (panel) => {
    const markup = render(panel);
    for (const style of avatarStyles) expect(markup).toContain(`class="mark ${style}"`);
    expect(markup).toContain('aria-label="2D avatar"');
    expect(markup).toMatch(/data-character="azusa(-sleepy)?"/);
    expect(markup).not.toContain("Avatar Debug");
    expect(markup).toContain('data-variant="dock"');
    expect(markup).not.toMatch(/3D model|Load local|Preview lip sync/);
    const picker = markup.match(/Character<select.*?<\/select>/)?.[0] ?? "";
    expect(picker.match(/<option /g)).toHaveLength(5);
    for (const name of ["Azusa (Day / Night)", "Azusa", "Azusa Sleepy", "Mihari", "Mio"]) expect(picker).toContain(">" + name + "<");
  });
  it.each(["mihari", "mio", "mahiro"] as const)("migrates %s independently of SVG colors", (model) => {
    const html = render("customize", model);
    expect(html).toContain(`data-character="${model === "mahiro" ? resolveVideoCharacter("azusa-auto") : model}"`);
    expect(html).toContain(controls.azusa.accessory);
    expect(html).toContain(controls.azusa.shadow);
    expect(html).toContain("Restore preset");
    expect(html.match(/type="color"/g)).toHaveLength(6);
    expect(html).not.toContain("/models/");
    const bean = html.match(/class="mark bean-grin"[\s\S]*?<\/svg>/)?.[0] ?? "";
    expect(bean).toContain("#3b7ff4");
  });
  it("shows Stop, the switcher and live PiP in mobile chat without the token meter", () => {
    const markup = render("chat");
    expect(markup).toContain('aria-label="Stop"');
    expect(markup).not.toContain('title="Send message"');
    expect(markup).not.toContain("18.4K");
    expect(markup).toContain('title="Bots &amp; Rooms"');
    expect(markup).toContain('aria-label="Bots &amp; Rooms, Azusa"');
    expect(markup).not.toContain("sidebar-toggle");
    expect(markup).toContain('aria-label="Collapse avatar"');
    expect(markup).toMatch(/<\/header>.*class="pip".*class="chat-body"><section class="stream"/s);
    expect(markup).toContain('aria-label="Settings"');
    expect(markup.match(/class="mark character-portrait" data-character="azusa(-sleepy)?" data-mood="thinking"/g)).toHaveLength(2);
  });
  it("leaves retry available during an active turn", () => {
    const markup = render("settings");
    expect(markup).toContain("Retry connection");
    expect(markup).toContain("iPhone Share Sheet");
    expect(markup).toContain("4 files · 10 MiB each · 16 MiB total");
    expect(markup).toContain("encoded JSON request within 24 MiB");
    expect(markup).toContain("/api/inbox");
    expect(markup).toContain("Copy JSON Payload");
    expect(markup).toContain("<summary>Advanced</summary>");
    expect(markup).not.toContain("disabled");
  });
});
