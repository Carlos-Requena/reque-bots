import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { AssistantText, splitAssistantText } from "./ChatBlocks.js";
import { MermaidViewer, renderDiagram } from "./MermaidViewer.js";

const code = "flowchart LR\n  A(Review) --> B(Publish)";

describe("MermaidViewer", () => {
  it("server-renders the card, caption and toolbar without accessing the DOM", () => {
    const html = renderToStaticMarkup(<MermaidViewer title="Release" code={code} caption="Friday" />);
    for (const text of ["Release", "Flujo", "Diagrama", "De dónde", "100%", "Ajustar", "Copiar", "Descargar SVG", "Ampliar", "Friday"])
      expect(html).toContain(text);
    expect(html).toContain("Dibujando");
    expect(html).toMatch(/class="diagram-expand"[^>]*aria-haspopup="dialog"[^>]*><svg.*?<\/svg><span>Ampliar<\/span><\/button>/s);
    expect(html).toMatch(/diagram-bar.*diagram-heading.*diagram-tools.*diagram-canvas.*diagram-zoom/s);
  });
  it("displays rejected source as inert text", () => {
    const html = renderToStaticMarkup(<MermaidViewer code={code + "\n<script>alert(1)</script>"} />);
    expect(html).toContain("diagram-warning");
    expect(html).toContain("&lt;script&gt;");
    expect(html).not.toMatch(/<script|Descargar SVG|Dibujando/);
  });
  it.each([false, true])("renders a real strict diagram in dark mode = %s", async (dark) => {
    const svg = decodeURIComponent(await renderDiagram(code, dark));
    expect(svg).toContain("data:image/svg+xml;charset=utf-8,<svg");
    expect(svg).toContain("<path");
    expect(svg).toContain("Review</text>");
    expect(svg).toContain(dark ? "#303540" : "#ffffff");
    expect(svg).toContain(dark ? "#c7d0de" : "#49566b");
    expect(svg).not.toMatch(/<foreignObject|<script|href=|onload=|<style|var\(--/);
  });
  it("rejects syntax errors without returning an error SVG", async () => {
    await expect(renderDiagram("flowchart LR\n A[", false)).rejects.toThrow();
  });
  it("isolates only complete top-level fences and preserves surrounding mentions", () => {
    const fence = "```mermaid\n" + code + "\n```";
    const embedded = "````markdown\n" + fence + "\n````";
    for (const plain of [embedded, "inline " + fence, "```mermaid\n" + code, "> " + fence])
      expect(splitAssistantText(plain)).toEqual([{ kind: "text", content: plain }]);
    const parts = splitAssistantText(["@Mio", fence, "@Mihari", fence].join("\r\n"));
    expect(parts.map((part) => part.kind)).toEqual(["text", "mermaid", "text", "mermaid"]);
    const html = renderToStaticMarkup(<AssistantText parts={parts} />);
    expect(html.match(/class="mermaid-card"/g)).toHaveLength(2);
    expect(html.match(/class="mention"/g)).toHaveLength(2);
  });
});
