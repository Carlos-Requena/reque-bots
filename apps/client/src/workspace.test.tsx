import { resolveVideoCharacter } from "./avatar/characterSchedule.js";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { Approval, Chat } from "./Chat.js";
import { NewGroup } from "./Groups.js";
import { groupRequest, localSession, previewGroup, sampleConversation } from "./conversation.js";
import { Connect } from "./Inspectors.js";
import { Studio } from "./Studio.js";
import { localDaemon } from "./daemonClient.js";
import { avatarStyles, controls, type Model } from "./preferences.js";
import { useDesk } from "./useDesk.js";
import { latest, useWorkspace } from "./useWorkspace.js";

function Surface({
  panel
}: {
  panel: "create" | "customize" | "chat" | "settings" | "group" | "newGroup" | "approval";
}) {
  const preview = useWorkspace(localDaemon, false);
  const desk = useDesk();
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
        desk={desk}
        mobile
        open={vi.fn()}
        call={vi.fn()}
        enter={vi.fn()}
      />
    );
  }
  if (panel === "chat")
    return (
      <Chat workspace={workspace} desk={desk} mobile open={vi.fn()} call={vi.fn()} enter={vi.fn()} back={vi.fn()} />
    );
  if (panel === "settings")
    return (
      <Connect workspace={workspace} connection={localDaemon} remember={false} connect={vi.fn()} />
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
      const sessions = [automation, previewGroup().session, localSession("mihari", "Notas")];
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
    expect(form).toMatch(/disabled=""[^>]*>Crear la sala/);
  });
  it("renders group mentions, three speaking avatars and persisted handoffs", () => {
    const markup = render("group");
    expect(markup).toContain("Sala de lanzamiento");
    expect(markup.match(/class="speaker"/g)).toHaveLength(3);
    expect(markup).toContain("Azusa → Mihari · Relevo 1");
    expect(markup).toContain("@Mio");
    expect(render("approval")).not.toContain("Permitir siempre");
    expect(render("approval")).toContain("En una sala no se puede permitir para siempre.");
  });
  it.each(["create", "customize"] as const)("offers all fifteen SVG avatars in %s", (panel) => {
    const markup = render(panel);
    for (const style of avatarStyles) expect(markup).toContain(`class="mark ${style}"`);
    expect(markup).toContain('aria-label="Avatar"');
    expect(markup).toMatch(/data-character="azusa(-sleepy)?"/);
    expect(markup).not.toContain("Probar los clips");
    expect(markup).toContain('data-variant="dock"');
    expect(markup).not.toMatch(/Modelo 3D|Cargar archivo/);
    const picker = markup.match(/class="character-picker".*?<\/div>/)?.[0] ?? "";
    expect(picker.match(/<button /g)).toHaveLength(5);
    expect(picker.match(/aria-pressed="true"/g)).toHaveLength(1);
    for (const name of ["Azusa, día y noche", "Azusa", "Azusa con sueño", "Mihari", "Mio"]) expect(picker).toContain(">" + name + "<");
  });
  it.each(["mihari", "mio", "mahiro"] as const)("migrates %s independently of SVG colors", (model) => {
    const html = render("customize", model);
    expect(html).toContain(`data-character="${model === "mahiro" ? resolveVideoCharacter("azusa-auto") : model}"`);
    expect(html).toContain(controls.azusa.accessory);
    expect(html).toContain(controls.azusa.shadow);
    expect(html).toContain("Volver a los de serie");
    expect(html.match(/type="color"/g)).toHaveLength(6);
    expect(html).not.toContain("/models/");
    const bean = html.match(/class="mark bean-grin"[\s\S]*?<\/svg>/)?.[0] ?? "";
    expect(bean).toContain("#3b7ff4");
  });
  it("shows Stop, the way back, the fan and the walking doll in a mobile chat that is working", () => {
    const markup = render("chat");
    expect(markup).toContain('aria-label="Parar"');
    expect(markup).not.toContain('aria-label="Enviar"');
    expect(markup).toContain('aria-label="Volver"');
    expect(markup).toContain('aria-label="Azusa, Pensando. Cambiar de chat"');
    expect(markup).toMatch(/class="walk" role="status".*data-mood="walk".*>Pensando</s);
    expect(markup).toMatch(/<span data-slot="true"><span class="face" data-character="azusa(-sleepy)?" data-mood="thinking"/);
    expect(markup).not.toContain("chat-scene");
  });
  it("leaves retry available during an active turn", () => {
    const markup = render("settings");
    expect(markup).toContain("Volver a conectar");
    expect(markup).toContain("Menú Compartir del iPhone");
    expect(markup).toContain("4 archivos de 10 MiB cada uno y 16 MiB en total");
    expect(markup).toContain("no puede pasar de 24 MiB");
    expect(markup).toContain("/api/inbox");
    expect(markup).toContain("Copiar contenido");
    expect(markup).not.toContain("disabled");
  });
});
