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
        back={vi.fn()}
        domain="localhost"
      />
    );
  }
  if (panel === "chat")
    return (
      <Chat workspace={workspace} mobile studio={false} open={vi.fn()} back={vi.fn()} domain="localhost" />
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
      const chat = localSession("research", "Routine: Planning");
      const automation = { ...localSession("research", "Planning"), sessionKind };
      const sessions = [automation, previewGroup().session, localSession("copy", "Notes")];
      expect(latest(sessions, "research")).toBeUndefined();
      expect(latest([...sessions, chat], "research")).toBe(chat);
    }
  );
  it("limits group creation to two through six unique participants", () => {
    const ids = ["research", "copy", "code", "design", "ops", "extra", "seventh"];
    for (let n = 2; n <= 6; n++)
      expect(groupRequest(ids.slice(0, n), " Team ")).toMatchObject({ title: "Team", isGroupChat: true });
    for (const invalid of [[], ["a"], ["a", "a"], ids]) expect(() => groupRequest(invalid, "")).toThrow();
    expect(groupRequest(ids.slice(0, 2), "  ").title).toBeUndefined();
    const form = render("newGroup");
    expect(form.match(/type="checkbox"/g)).toHaveLength(5);
    expect(form).toMatch(/disabled=""[^>]*>Create group/);
  });
  it("renders group mentions, both speaking avatars and one persisted handoff", () => {
    const markup = render("group");
    expect(markup).toContain("Launch room");
    expect(markup.match(/class="speaker"/g)).toHaveLength(2);
    expect(markup).toContain("Research Bot → Copy Bot · Handoff 1");
    expect(markup).toContain("@Design Bot");
    expect(render("approval")).not.toContain(">Always allow</button>");
  });
  it.each(["create", "customize"] as const)("offers all fifteen SVG avatars in %s", (panel) => {
    const markup = render(panel);
    for (const style of avatarStyles) expect(markup).toContain(`class="mark ${style}"`);
    expect(markup).toContain('aria-label="2D avatar"');
    expect(markup).toContain('data-character="azusa"');
    expect(markup).toContain("Avatar Debug");
    expect(markup).toContain('data-variant="dock"');
    expect(markup).not.toMatch(/3D model|Load local|Preview lip sync/);
    const picker = markup.match(/Character<select.*?<\/select>/)?.[0] ?? "";
    expect(picker.match(/<option /g)).toHaveLength(4);
    for (const name of ["Azusa", "Azusa Sleepy", "Mihari", "Mio"]) expect(picker).toContain(">" + name + "<");
  });
  it.each(["mihari", "mio", "mahiro"] as const)("migrates %s independently of SVG colors", (model) => {
    const html = render("customize", model);
    expect(html).toContain(`data-character="${model === "mahiro" ? "azusa" : model}"`);
    expect(html).toContain(controls["ralsei-classic"].accessory);
    expect(html).toContain(controls["ralsei-classic"].shadow);
    expect(html).toContain("Restore preset");
    expect(html.match(/type="color"/g)).toHaveLength(6);
    expect(html).not.toContain("/models/");
    const bean = html.match(/class="mark bean-grin"[\s\S]*?<\/svg>/)?.[0] ?? "";
    expect(bean).toContain("#3b7ff4");
  });
  it("shows Stop, tokens, the Studio control and both active marks in mobile chat", () => {
    const markup = render("chat");
    expect(markup).toContain("Stop</button>");
    expect(markup).not.toContain('title="Send message"');
    expect(markup).toContain("18.4K");
    expect(markup).toContain('title="Studio"');
    expect(markup.match(/class="mark ralsei" data-mood="thinking"/g)).toHaveLength(2);
  });
  it("leaves retry available during an active turn", () => {
    const markup = render("settings");
    expect(markup).toContain("Retry connection");
    expect(markup).not.toContain("disabled");
  });
});
