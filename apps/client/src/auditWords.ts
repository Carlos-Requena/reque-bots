import { own, reasonText } from "./labels.js";

const named = (id = "") => id.replace(/^./, (letter) => letter.toUpperCase());

type Write = (...parts: string[]) => string;

const LINES: readonly (readonly [RegExp, Write])[] = [
  [/^User '([^']+)' messaged bot '([^']+)'\.$/, (_user, bot) => "Escribiste a " + named(bot) + "."],
  [/^Bot '([^']+)' replied through (.+)\.$/, (bot, model) => named(bot) + " contestó con " + named(model) + "."],
  [/^Bot '([^']+)' asked for an action \((.+)\)\.$/, (bot, kind) => named(bot) + " quiso hacer algo (" + kind + ")."],
  [/^Bot '([^']+)' requested '([^']+)' \((allow|ask|deny)\)\. ([^]*)$/, (bot, key, verdict, reason = "") =>
    named(bot) + (verdict === "allow" ? " tiene permiso para " : verdict === "ask" ? " te pidió permiso para " : " no pudo usar ") + key + ". " + reasonText(reason)],
  [/^Turn by bot '([^']+)' waits for approval '[^']+'\.$/, (bot) => named(bot) + " espera tu permiso."],
  [/^Turn by bot '([^']+)' was interrupted by a restart\.$/, (bot) => "Se cortó una respuesta de " + named(bot) + " al reiniciar."],
  [/^User '[^']+' chose (allow_once|always_allow|deny) for '([^']+)'\.$/, (action, key) =>
    (action === "deny" ? "Denegaste " : action === "always_allow" ? "Permitiste siempre " : "Permitiste una vez ") + key + "."],
  [/^User '[^']+' resumed bot '([^']+)' after approval '[^']+'\.$/, (bot) => named(bot) + " siguió con tu permiso."],
  [/^A standing rule granted '([^']+)'\. ([^]*)$/, (key, reason) => "Una norma tuya permitió " + key + ". " + reasonText(reason)],
  [/^Created (group|1:1) session with (.+)\.$/, (kind, bots = "") =>
    (kind === "group" ? "Sala nueva con " : "Chat nuevo con ") + bots.split(", ").map(named).join(", ") + "."],
  [/^Bot '([^']+)' (asked|delegated a task to) bot '([^']+)', which created (\d+) file\(s\)\.$/, (from, verb, to, files) =>
    named(from) + (verb === "asked" ? " preguntó a " : " le pasó un encargo a ") + named(to) + (files === "0" ? "." : ", que hizo " + files + " archivos.")],
  [/^Bot '([^']+)' handed the conversation to '([^']+)' \(handoff .*\)\.$/, (from, to) => named(from) + " dio paso a " + named(to) + "."],
  [/^Bot '([^']+)' showed a (mermaid|plan|choice) in the chat\.$/, (bot, kind) =>
    named(bot) + (kind === "mermaid" ? " dibujó un diagrama." : kind === "plan" ? " hizo un plan." : " te hizo una pregunta.")],
  [/^Bot '([^']+)' created its page '[^']+' with (\d+) block\(s\)\.$/, (bot, blocks) => named(bot) + " hizo un panel de " + blocks + " bloques."],
  [/^Bot '([^']+)' updated block '[^']+' of its page '[^']+'\.$/, (bot) => named(bot) + " cambió un bloque de su panel."],
  [/^Bot '([^']+)' created the (\w+) file '[^']+' \((\d+) bytes\)\.$/, (bot, format = "") => named(bot) + " hizo un archivo " + format.toUpperCase() + "."],
  [/^Deleted generated file '[^']+' of bot '([^']+)'\.$/, (bot) => "Se borró un archivo de " + named(bot) + "."],
  [/^Bot '([^']+)' checked its watch '[^']+'\.$/, (bot) => named(bot) + " miró una web vigilada."],
  [/^Bot '([^']+)' ran a command in zone '([^']+)' \(exit (-?\d+)\)\.$/, (bot, zone, code) =>
    named(bot) + " ejecutó un comando en " + zone + (code === "0" ? "." : ", con error " + code + ".")],
  [/^Bot '([^']+)' fell back from (.+) to (.+) \((.+)\)\.$/, (bot, from, to) => named(bot) + " pasó de " + from + " a " + to + "."],
  [/^MCP call '([^']+)' by bot '([^']+)' was blocked: ([^]*)$/, (key, bot, reason) => "Se bloqueó " + key + ", que quería usar " + named(bot) + ". " + reason],
  [/^MCP call '([^']+)' by bot '([^']+)' is allowed \((?:.+)\) to (.+)\.$/, (key, bot, host) => named(bot) + " va a usar " + key + " en " + host + "."],
  [/^MCP call '([^']+)' by bot '([^']+)' completed\.$/, (key, bot) => named(bot) + " usó " + key + "."],
  [/^MCP call '([^']+)' by bot '([^']+)' failed after it was sent: ([^]*)$/, (key, bot, reason) =>
    named(bot) + " usó " + key + " y falló después de enviarse. " + reason],
  [/^Turn by bot '([^']+)' failed \((.+)\)\.$/, (bot, code) => "Falló una respuesta de " + named(bot) + " (" + code + ")."],
  [/^Bot '([^']+)' took over from '([^']+)'\.$/, (bot, from) => named(bot) + " siguió donde lo dejó " + named(from) + "."],
  [/^Compacted (\d+) messages \(.*\): (\d+) to (\d+) tokens\.$/, (count, before, after) =>
    "Se resumieron " + count + " mensajes, de " + before + " a " + after + " tokens."],
  [/^Reset the context window from (\d+) tokens\. Memories were kept\.$/, (count) => "Se vació el contexto (" + count + " tokens). La memoria sigue."],
  [/^The owner turned proactivity (on|off) for bot '([^']+)'\.$/, (state, bot) =>
    (state === "on" ? "Encendiste" : "Apagaste") + " la iniciativa de " + named(bot) + "."],
  [/^Created routine '[^']+' for bot '([^']+)'/, (bot) => "Rutina nueva de " + named(bot) + "."],
  [/^Added clock trigger '[^']+' to routine '[^']+': (daily|weekdays|weekly|once) at (\d\d:\d\d) \((.+)\)\.$/, (repeat, time, zone) =>
    "Rutina puesta " + (repeat === "daily" ? "todos los días" : repeat === "weekdays" ? "de lunes a viernes" : repeat === "weekly" ? "algunos días" : "una vez") + " a las " + time + " (" + zone + ")."],
  [/^Bot '([^']+)' created its routine '[^']+'\.$/, (bot) => named(bot) + " creó una rutina con tu permiso."],
  [/^Bot '([^']+)' (saved|proposed) a memory\.$/, (bot, verb) => named(bot) + (verb === "saved" ? " guardó algo en su memoria." : " propuso recordar algo.")],
  [/^Bot '([^']+)' created its watch '[^']+'\.$/, (bot) => named(bot) + " empezó a vigilar una web."],
  [/^Bot '([^']+)' read a page of '([^']+)'\.$/, (bot, host) => named(bot) + " leyó una página de " + host + "."],
  [/^User '[^']+' edited '([^']+)' before deciding\.$/, (key) => "Cambiaste " + key + " antes de decidir."],
  [/^Bot '([^']+)' listed its routines\.$/, (bot) => named(bot) + " miró sus rutinas."],
  [/^Bot '([^']+)' changed its routine '[^']+': (pause|resume|delete)\.$/, (bot, change) =>
    named(bot) + (change === "pause" ? " pausó" : change === "resume" ? " encendió" : " borró") + " una rutina con tu permiso."],
  [/^Bot '([^']+)' used the expense ledger: (add|query|change|goals|board|import)\.$/, (bot, deed) => named(bot) + (
    deed === "add" ? " apuntó gastos." : deed === "query" ? " miró tus gastos." : deed === "change" ? " corrigió un gasto." :
    deed === "goals" ? " cambió tus objetivos de gasto." : deed === "board" ? " cambió tu panel de gastos." : " importó tu extracto de Revolut.")],
  [/^Logged (\d+) expense\(s\) from (?:chat|manual)\.$/, (count) => count === "1" ? "Un gasto nuevo." : count + " gastos nuevos."],
  [/^Changed expense '[^']+': /, () => "Se corrigió un gasto."],
  [/^Kept expense '[^']+' apart from its row of the statement\.$/, () => "Dijiste que dos pagos parecidos son distintos."],
  [/^Joined expense '[^']+' with its row of the statement\.$/, () => "Se juntaron dos apuntes del mismo pago."],
  [/^Deleted expense '[^']+'\.$/, () => "Se borró un gasto."],
  [/^Changed the expense goals\.$/, () => "Cambiaron tus objetivos de gasto."],
  [/^(?:Changed|Restored) the expense board/, () => "Cambió tu panel de gastos."],
  [/^Imported a Revolut statement: (\d+) added, (\d+) known, (\d+) matched, (\d+) ignored, (\d+) unreadable\.$/, (added) => "Extracto de Revolut importado, con " + added + " pagos nuevos."],
  [/^Updated bot '([^']+)': /, (bot) => "Cambiaste a " + named(bot) + "."],
  [/^Registered MCP server '([^']+)'/, (server) => "Se añadió el servidor " + server + "."]
];

/** One line of the log in the owner's words. What it does not know stays as the daemon wrote it. */
export function auditText(summary: string) {
  for (const [pattern, write] of LINES) {
    const match = pattern.exec(summary);
    if (match) return write(...match.slice(1));
  }
  return summary;
}

const NETWORK: Readonly<Record<string, string>> = {
  "Install Tailscale on this Mac, then sign in.": "Instala Tailscale en este Mac y entra con tu cuenta.",
  "Open Tailscale on this Mac and turn it on.": "Abre Tailscale en este Mac y enciéndelo.",
  "Open Tailscale on this Mac and sign in.": "Abre Tailscale en este Mac y entra con tu cuenta.",
  "An admin of your tailnet must approve this Mac in the Tailscale admin console.": "Quien administra tu red de Tailscale tiene que aceptar este Mac en su consola.",
  "Turn on MagicDNS and HTTPS certificates in the DNS page of the Tailscale admin console.": "Activa MagicDNS y los certificados HTTPS en la página DNS de la consola de Tailscale.",
  "Tailscale did not answer. Open the Tailscale app and try again.": "Tailscale no contesta. Abre su app y prueba otra vez.",
  "Tailscale did not report a .ts.net address for this Mac.": "Tailscale no ha dado una dirección .ts.net para este Mac.",
  "The Tailscale address of this Mac already serves something else, which was left as it is.": "La dirección de Tailscale de este Mac ya sirve otra cosa. Se ha dejado como estaba.",
  "Tailscale Funnel is on for this address, so it is open to the internet. Turn Funnel off for port 443 first.": "Tailscale Funnel está encendido y esta dirección se ve desde internet. Apágalo antes para el puerto 443.",
  "Another service uses the /api path of this Tailscale address, which Requena Bots needs. It was left as it is.": "Otro servicio usa la ruta /api de esta dirección, y Requena Bots la necesita. Se ha dejado como estaba.",
  "Tailscale Serve did not start. Try again from this Mac.": "Tailscale Serve no ha arrancado. Prueba otra vez desde este Mac.",
  "Tailscale Serve did not stop. Try again from this Mac.": "Tailscale Serve no se ha parado. Prueba otra vez desde este Mac.",
  "A tailscale serve command in a terminal keeps this address open. Stop it there.": "Un comando de Tailscale en una terminal mantiene abierta esta dirección. Páralo allí."
};

export function networkText(detail: string) {
  return own(NETWORK, detail) ?? detail;
}
