import {
  Activity, AudioWaveform, BookOpen, Bot, ChevronRight, ClipboardList, Download, Gauge, KeyRound, LibraryBig, LifeBuoy,
  Link, Monitor, MoonStar, Plug, Radar, Repeat, ServerCog, ShieldCheck, Sparkles, Users, Webhook, type LucideIcon
} from "lucide-react";
import { themes, type Theme } from "./preferences.js";
import { Tabs } from "./Controls.js";
import type { Workspace } from "./useWorkspace.js";

export const PANELS = {
  "Settings": "Ajustes",
  "Studio": "Bots y aspecto",
  "Create New Bot": "Nuevo bot",
  "New group": "Nueva sala",
  "Memory": "Memoria",
  "Automations": "Rutinas y habilidades",
  "Skills & Routines": "Biblioteca avanzada",
  "Proactivity": "Iniciativa propia",
  "Team scope": "Habilidades del equipo",
  "Apps": "Apps",
  "Models": "Modelos",
  "Fallback": "Reserva de modelos",
  "Plugins & Security": "Servidores y permisos de apps",
  "Hooks": "Hooks firmados",
  "Vault": "Claves",
  "Approvals": "Permisos",
  "Audit log": "Registro",
  "Computer": "Ordenador",
  "Context window": "Contexto de este chat",
  "Connection": "Conexión con el Mac",
  "Updates": "Actualizaciones",
  "Avatar Debug": "Probar los clips"
} as const;

export type Panel = keyof typeof PANELS;

type Row = readonly [Panel, LucideIcon, string];

const GROUPS: readonly (readonly [string, readonly Row[]])[] = [
  ["Tu equipo", [
    ["Studio", Bot, "Personaje, avatar y colores"],
    ["Memory", BookOpen, "Lo que saben de ti"],
    ["Automations", Repeat, "Horarios, webs vigiladas y habilidades"],
    ["Proactivity", Radar, "Lo que pueden mirar por su cuenta"],
    ["Team scope", Users, "Lo que comparten entre ellas"]
  ]],
  ["Conexiones", [
    ["Apps", Plug, "Correo, calendario y el resto"],
    ["Models", Sparkles, "Claude, Codex y otros"],
    ["Fallback", LifeBuoy, "Quién contesta si uno falla"],
    ["Vault", KeyRound, "Guardadas en tu Mac"],
    ["Plugins & Security", ServerCog, "Servidores MCP a mano"],
    ["Hooks", Webhook, "Avisos firmados a otros servicios"]
  ]],
  ["Control", [
    ["Approvals", ShieldCheck, "Lo que está esperando"],
    ["Audit log", ClipboardList, "Todo lo que han hecho"],
    ["Computer", Monitor, "Zonas y comandos"],
    ["Context window", Gauge, "Cuánto recuerda de este chat"],
    ["Skills & Routines", LibraryBig, "Edición completa"]
  ]],
  ["Este dispositivo", [
    ["Connection", Link, "Emparejar, dirección y Compartir del iPhone"],
    ["Updates", Download, "Versión instalada"],
    ["Avatar Debug", AudioWaveform, "Clips, gestos y emociones"]
  ]]
];

const themeNames: Record<Theme, string> = { System: "Automático", Light: "Claro", Dark: "Noche" };

export function Menu({ w, open, theme, setTheme }: {
  w: Workspace; open: (panel: Panel) => void; theme: Theme; setTheme: (theme: Theme) => void;
}) {
  return (
    <div className="menu">
      {GROUPS.map(([title, rows]) => (
        <section key={title}>
          <h3>{title}</h3>
          <div className="menu-card">
            {rows.map(([panel, Icon, note]) => (
              <button type="button" key={panel} onClick={() => open(panel)}>
                <span className="menu-icon"><Icon /></span>
                <span><b>{PANELS[panel]}</b><small>{note}</small></span>
                {panel === "Approvals" && w.approvals.length > 0 && <i>{w.approvals.length}</i>}
                <ChevronRight />
              </button>
            ))}
            {title === "Este dispositivo" && (
              <div className="menu-theme">
                <span className="menu-icon"><MoonStar /></span><b>Aspecto</b>
                <Tabs label="Aspecto" items={themes} names={themeNames} active={theme} select={setTheme} />
              </div>
            )}
          </div>
        </section>
      ))}
      {w.api && <section>
        <h3>Modelos en tu Mac</h3>
        <div className="menu-card">
          {w.providers.map((provider) => (
            <div className="menu-line" key={provider.provider}>
              <span className="menu-icon"><Activity /></span>
              <span><b>{provider.provider[0]?.toUpperCase() + provider.provider.slice(1)}</b><small>{provider.detail}</small></span>
              <em data-ok={provider.available}>{provider.available ? "Listo" : "No disponible"}</em>
            </div>
          ))}
        </div>
      </section>}
    </div>
  );
}
