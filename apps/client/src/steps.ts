import { toolPresentation } from "./ChatBlocks.js";

const PHRASES: readonly (readonly [RegExp, string])[] = [
  [/^(?:Thinking[.…]*)?$/, "Pensando"],
  [/^Reviewing tool output$/, "Repasando el resultado"],
  [/^Running a read-only command$/, "Mirando en el ordenador"],
  [/^Searching the web$/, "Buscando en internet"],
  [/^Using a tool$/, "Usando una herramienta"],
  [/^Using Composio$/, "Abriendo tus apps"],
  [/^Using Weather$/, "Mirando el tiempo"],
  [/^Consulting (.+?)\.*$/, "Preguntando a $1"],
  [/^Delegating to (.+?)\.*$/, "Se lo pasa a $1"],
  [/^(?:Antigravity ready|Claude ready \(.*\))$/, "Preparando la respuesta"],
  [/^Provider (.+) unavailable \(.*\); switching to (.+)\.$/, "$1 no responde. Paso a $2"],
  [/^The bot asked for an action that did not run: .*$/, "Un paso no se ha podido hacer"],
  [/^A tool call was ignored: .*$/, "Un paso no se ha podido hacer"],
  [/^This message is too long for one turn: .*$/, "El mensaje es muy largo. Leo lo principal"],
  [/^The reply appears after its inference hooks have checked it\.$/, "Revisando la respuesta antes de enseñarla"]
];

/** The daemon reports its progress in English. This is how the app says it. */
export function stepLabel(status: string): string {
  const text = status.trim();
  const phrase = PHRASES.find(([pattern]) => pattern.test(text));
  if (phrase) return text.replace(phrase[0], phrase[1]);
  const tool = /^Using (.+)$/.exec(text)?.[1];
  return tool ? "Usando " + toolPresentation(tool.replace(/^mcp__/, "").replace("__", ".")).label : text;
}
