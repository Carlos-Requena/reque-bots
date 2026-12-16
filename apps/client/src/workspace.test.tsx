import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { Chat } from "./Chat.js";
import { Settings } from "./Inspectors.js";
import { Studio } from "./Studio.js";
import { localDaemon } from "./daemonClient.js";
import { avatarStyles } from "./preferences.js";
import { useWorkspace } from "./useWorkspace.js";

function Surface({ panel }: { panel: "create" | "customize" | "chat" | "settings" }) {
  const preview = useWorkspace(localDaemon, false);
  const workspace = { ...preview, connecting: false, busy: true, stop: vi.fn(), mood: "thinking" as const };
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
  function render(panel: Parameters<typeof Surface>[0]["panel"]) {
    vi.stubGlobal("localStorage", { getItem: () => null });
    try {
      return renderToStaticMarkup(<Surface panel={panel} />);
    } finally {
      vi.unstubAllGlobals();
    }
  }

  it.each(["create", "customize"] as const)("offers all ten avatars in %s", (panel) => {
    const markup = render(panel);
    for (const style of avatarStyles) expect(markup).toContain(`class="mark ${style}"`);
    expect(markup).toContain('aria-label="2D avatar"');
    expect(markup).toContain('aria-label="Ralsei-Bot.');
  });
  it("shows Stop, tokens, the 3D control and both active marks in mobile chat", () => {
    const markup = render("chat");
    expect(markup).toContain("Stop</button>");
    expect(markup).not.toContain('title="Send message"');
    expect(markup).toContain("18.4K");
    expect(markup).toContain("3D Bot");
    expect(markup.match(/class="mark ralsei" data-mood="thinking"/g)).toHaveLength(2);
  });
  it("leaves retry available during an active turn", () => {
    const markup = render("settings");
    expect(markup).toContain("Retry connection");
    expect(markup).not.toContain("disabled");
  });
});
