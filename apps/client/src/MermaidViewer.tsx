import { memo, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { AlertCircle, Check, Copy, Download, Maximize2, Minus, Plus, Workflow, X } from "lucide-react";
import { validateMermaidSource, type MermaidDiagramType } from "@requena-bots/shared";

const titles: Record<MermaidDiagramType, string> = {
  flowchart: "Flowchart", graph: "Flowchart", sequenceDiagram: "Sequence Diagram",
  stateDiagram: "State Diagram", "stateDiagram-v2": "State Diagram", classDiagram: "Class Diagram",
  erDiagram: "ER Diagram", gantt: "Gantt Chart", pie: "Pie Chart", mindmap: "Mindmap",
  timeline: "Timeline", gitGraph: "Git Graph", "xychart-beta": "XY Chart", quadrantChart: "Quadrant Chart",
  journey: "User Journey", C4Context: "C4 Context", C4Container: "C4 Container", C4Component: "C4 Component",
  "sankey-beta": "Sankey Diagram", "block-beta": "Block Diagram", "packet-beta": "Packet Diagram",
  "architecture-beta": "Architecture Diagram"
};

function watchTheme(refresh: () => void) {
  if (typeof MutationObserver === "undefined") return () => undefined;
  const observer = new MutationObserver(refresh);
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
  return () => observer.disconnect();
}

export async function renderDiagram(code: string, dark: boolean) {
  if (!validateMermaidSource(code).ok) throw new Error("Invalid diagram source");
  const { default: mermaid } = await import("mermaid");
  const ink = dark ? "#f4f4f5" : "#18181b";
  const background = dark ? "#18181b" : "#ffffff";
  const border = dark ? "#707987" : "#9ca8b8";
  const line = dark ? "#c7d0de" : "#49566b";
  const panel = dark ? "#23252c" : "#f3f5f8";
  const config = {
    startOnLoad: false, securityLevel: "strict", suppressErrorRendering: true, htmlLabels: false,
    imageLabels: false, linkSchemes: [], output: { cssVariables: false, dataAst: false },
    flowchart: { htmlLabels: false, curve: "basis", padding: 14 },
    theme: "base",
    themeVariables: {
      darkMode: dark, fontFamily: "Inter, Arial, sans-serif", fontSize: "15px", background,
      primaryColor: dark ? "#303540" : "#ffffff", primaryBorderColor: border,
      secondaryColor: panel, tertiaryColor: panel, primaryTextColor: ink, secondaryTextColor: ink,
      tertiaryTextColor: ink, textColor: ink, nodeTextColor: ink, lineColor: line, arrowheadColor: line,
      clusterBkg: panel, clusterBorder: border, edgeLabelBackground: background, actorLineColor: line,
      signalColor: line, signalTextColor: ink, noteBkgColor: panel, noteTextColor: ink, noteBorderColor: border
    }
  } as const;
  mermaid.initialize(config);
  const { svg } = await mermaid.render("diagram-" + crypto.randomUUID(), code);
  const { sanitizeMermaidSvg } = await import("./mermaidSanitize.js");
  const clean = sanitizeMermaidSvg(svg);
  if (!clean) throw new Error("Invalid SVG");
  return "data:image/svg+xml;charset=utf-8," + encodeURIComponent(clean);
}

const initial = { x: 0, y: 0, zoom: 1 };
function DiagramCanvas({ url, title, close }: { url: string; title: string; close?: () => void }) {
  const [view, setView] = useState(initial);
  const canPan = close !== undefined || view.zoom > 1;
  const canvas = useRef<HTMLDivElement>(null);
  const drag = useRef<{ id: number; x: number; y: number } | null>(null);
  function zoom(factor: number, x = 0, y = 0) {
    setView((old) => {
      const scale = Math.min(8, Math.max(0.25, old.zoom * factor));
      if (!close && scale <= 1) return { ...initial, zoom: scale };
      return { zoom: scale, x: x + (old.x - x) * scale / old.zoom, y: y + (old.y - y) * scale / old.zoom };
    });
  }
  useEffect(() => {
    const element = canvas.current;
    if (!element) return;
    function wheel(event: WheelEvent) {
      if (!event.ctrlKey && !event.metaKey) return;
      event.preventDefault();
      const rect = canvas.current?.getBoundingClientRect();
      if (rect) zoom(Math.exp(-event.deltaY * 0.003), event.clientX - rect.left - rect.width / 2,
        event.clientY - rect.top - rect.height / 2);
    }
    element.addEventListener("wheel", wheel, { passive: false });
    return () => element.removeEventListener("wheel", wheel);
  }, []);
  return (
    <div ref={canvas} className="diagram-canvas" data-pan={canPan}
      onPointerDown={(event) => {
        if (!canPan || event.button !== 0 || !event.isPrimary) return;
        event.currentTarget.setPointerCapture(event.pointerId);
        drag.current = { id: event.pointerId, x: event.clientX - view.x, y: event.clientY - view.y };
      }}
      onPointerMove={(event) => {
        const start = drag.current;
        if (!canPan || start?.id !== event.pointerId) return;
        const x = event.clientX - start.x;
        const y = event.clientY - start.y;
        setView((old) => ({ ...old, x, y }));
      }}
      onLostPointerCapture={() => { drag.current = null; }}>
      {url ? <img alt={title} src={url} draggable={false}
        style={{ transform: "translate(" + view.x + "px," + view.y + "px) scale(" + view.zoom + ")" }} />
        : <small role="status">Drawing diagram…</small>}
      <div className="diagram-zoom" onPointerDown={(event) => event.stopPropagation()}>
        <button title="Zoom out" aria-label="Zoom out" onClick={() => zoom(0.8)}><Minus /></button>
        <button title="Reset zoom" onClick={() => setView(initial)}>{Math.round(view.zoom * 100) + "%"}</button>
        <button title="Zoom in" aria-label="Zoom in" onClick={() => zoom(1.25)}><Plus /></button>
        <button onClick={() => setView(initial)}>Fit</button>
        {close && <button aria-label="Close diagram" onClick={close}><X /></button>}
      </div>
    </div>
  );
}

interface ViewerProps {
  code: string;
  title?: string | undefined;
  caption?: string | undefined;
}

export const MermaidViewer = memo(function MermaidViewer({ code, title, caption }: ViewerProps) {
  const validation = validateMermaidSource(code);
  const dark = useSyncExternalStore(watchTheme, () => document.documentElement.dataset.theme === "Dark", () => false);
  const [rendered, setRendered] = useState<{ code: string; dark: boolean; url: string }>();
  const [source, setSource] = useState(false);
  const [copied, setCopied] = useState<"Copy" | "Copied" | "Copy failed">("Copy");
  const dialog = useRef<HTMLDialogElement>(null);
  const [expanded, expand] = useState(false);
  const type = validation.ok ? titles[validation.diagramType] : "Mermaid";
  const label = title ?? type;
  const result = rendered?.code === code && rendered.dark === dark ? rendered.url : undefined;
  const problem = !validation.ok ? validation.reason : result === "" ? "Check the diagram syntax and try again." : "";
  useEffect(() => {
    if (!validation.ok) return;
    let active = true;
    const finish = (url: string) => {
      if (active) setRendered({ code, dark, url });
    };
    void renderDiagram(code, dark).then(finish, () => finish(""));
    return () => { active = false; };
  }, [code, dark, validation.ok]);
  useEffect(() => {
    if (copied === "Copy") return;
    const timer = setTimeout(() => setCopied("Copy"), 1800);
    return () => clearTimeout(timer);
  }, [copied]);
  useEffect(() => {
    if (expanded) dialog.current?.showModal();
  }, [expanded]);
  async function copy() {
    try {
      await navigator.clipboard.writeText(code);
      setCopied("Copied");
    } catch {
      setCopied("Copy failed");
      setSource(true);
    }
  }
  return (
    <article className="mermaid-card" aria-label={label}>
      <div className="diagram-bar">
        <div className="diagram-heading">
          <Workflow /><strong>{label}</strong><small>{title ? type : "Mermaid"}</small>
        </div>
        <div className="diagram-tools">
          {!problem && <div role="group" aria-label="Diagram view">
            <button aria-pressed={!source} onClick={() => setSource(false)}>Diagram</button>
            <button aria-pressed={source} onClick={() => setSource(true)}>Source</button>
          </div>}
          <button onClick={copy} title="Copy Mermaid source">{copied === "Copied" ? <Check /> : <Copy />}{copied}</button>
          {!problem && <a aria-label="Export SVG" title="Export SVG" download="diagram.svg" href={result || undefined}
            aria-disabled={!result}><Download /><span>Export SVG</span></a>}
        </div>
        {!problem && <button className="diagram-expand" title="Expand" aria-label="Expand" aria-haspopup="dialog"
          disabled={!result} onClick={() => expand(true)}><Maximize2 /><span>Expand</span></button>}
      </div>
      {problem && <div className="diagram-warning" role="status"><AlertCircle />{problem}</div>}
      {source || problem ? <pre><code>{code}</code></pre> : <DiagramCanvas url={result ?? ""} title={label} />}
      {caption && <p className="diagram-caption">{caption}</p>}
      {expanded && <dialog className="diagram-lightbox" aria-label={label} ref={dialog} onClose={() => expand(false)}>
        <strong>{label}</strong>
        {problem ? <button onClick={() => dialog.current?.close()}>Close diagram</button> :
          <DiagramCanvas url={result ?? ""} title={label} close={() => dialog.current?.close()} />}
      </dialog>}
    </article>
  );
});
