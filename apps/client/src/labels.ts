import { expenseNotice } from "./expenseWords.js";

/** Looks up a text that comes from a bot, an app or the owner, without reaching what every object inherits. */
export function own<T>(map: Readonly<Record<string, T>>, key: string): T | undefined {
  return Object.hasOwn(map, key) ? map[key] : undefined;
}

/** The title of something found. The daemon puts an English word before the name of a routine. */
export function findingTitle({ kind, title, body = "" }: { kind: string; title: string; body?: string }) {
  if (kind === "proactive") return expenseNotice({ title, body })?.title ?? title;
  return kind === "routine" ? title.replace(/^Routine: (?=\S)/, "") : title;
}

const bodies: Readonly<Record<string, string>> = {
  "Done with your permission.": "Hecho, con tu permiso.",
  "You allowed it, but the Mac stopped in the middle. Check whether it was done before you ask again.":
    "Lo permitiste, pero el Mac se paró a la mitad. Mira si llegó a hacerse antes de pedirlo otra vez.",
  "Allowed, but it could not be done.": "Lo permitiste, pero no se ha podido hacer. Mira el motivo en su chat."
};

/** The text of something found. The daemon writes its own short sentences in English. */
export function findingBody(body: string) {
  return own(bodies, body) ?? body;
}

const names: Readonly<Record<string, string>> = {
  angry: "Enfadada", annoyed: "Molesta", bored: "Aburrida", celebrate: "Celebra", cheer: "Anima", clap: "Aplaude",
  confused: "Confundida", cry: "Llora", curious: "Curiosa", excited: "Emocionada", explain: "Explica", furious: "Furiosa",
  goodbye: "Se despide", happy: "Contenta", hello: "Saluda", idea: "Idea", laugh: "Se ríe", love: "Cariño", nervous: "Nerviosa",
  neutral: "Tranquila", no: "Dice que no", nod: "Asiente", pout: "Pucheros", proud: "Orgullosa", sad: "Triste",
  scared: "Asustada", shocked: "Pasmada", shrug: "Se encoge", shy: "Tímida", sorry: "Lo siente", surprised: "Sorprendida",
  thanks: "Da las gracias", tired: "Cansada",
  aborted: "Parado", account: "Sobre ti", allow_all: "Sin límite", allowlist: "Solo los sitios permitidos",
  allowlist_only: "Solo los sitios permitidos", approval_decision: "Permiso contestado", approval_required: "Pide permiso",
  approved: "Aceptado", ask_first: "Pregunta antes", automation_hub: "Rutinas", background: "En segundo plano",
  blocked: "Bloqueado", bot_handoff: "Se lo pasa a otra", bot_lifecycle: "Bot", browser_navigation: "Navegador",
  calendar: "Calendario", chat: "Chat", clock: "A una hora", code: "Con un programa", code_routine_executed: "Rutina con programa",
  completed: "Hecho", context_compaction: "Resumen del contexto", daily: "Del día", degraded: "Con problemas",
  delegate_to_bot: "Encargo a otra", delegation: "Encargo", deny_all: "Sin salida a internet", destructive: "Puede borrar",
  dismissed: "Descartado", drive: "Drive", error: "Error", event: "Aviso", expired: "Caducado", failed: "Ha fallado",
  file_create: "Archivo nuevo", github: "GitHub", gmail: "Gmail", guardrail: "Límite", handoff: "Relevo",
  healthy: "Responde", hibernated: "Dormida", high: "Mucho", in_progress: "En marcha", inference_hook: "Hook",
  inference_hook_change: "Cambio en un hook", ios_shortcut: "Atajo del iPhone", llm: "La hace el bot",
  long_term: "De siempre", low: "Poco", mail: "Correo", manual: "A mano", max: "Al máximo", mcp_server_change: "Cambio en una app",
  tool_call: "Uso de una app", mcp_tool_call: "Uso de una app", medium: "Normal", memory_change: "Memoria", memory_proposal: "Propuesta de memoria", memory_save: "Memoria", watch_create: "Web vigilada", web_fetch: "Lee una web",
  expense_add: "Gasto apuntado", expense_query: "Tus gastos", expense_change: "Cambio en tus gastos", expense_goals: "Objetivos de gasto", expense_board: "Panel de gastos", expense_import: "Extracto importado",
  minimal: "Lo mínimo", needs_reconciliation: "Por revisar", none: "Nada", page_create: "Página nueva",
  page_update: "Cambio en una página", pending: "Pendiente", pending_review: "Por revisar", policy_blocked: "No permitido",
  post_response: "Tras contestar", pre_model: "Antes de pensar", pre_tool: "Antes de usar una app", preference: "Preferencia",
  proactive: "Por iniciativa propia", proactive_check: "Iniciativa propia", proactivity: "Iniciativa propia",
  provider_error: "Falla el modelo", read: "Solo mira", rejected: "Rechazado", routine: "Rutina", routine_create: "Rutina nueva", routine_change: "Cambio en una rutina", routine_list: "Sus rutinas", rule: "Norma",
  rule_change: "Cambio de permisos", running: "En marcha", sandbox_exec: "Comando en el ordenador",
  sandbox_lifecycle: "Zona del ordenador", schedule: "Horario", session_lifecycle: "Chat", shell_command: "Comando",
  skill_activated: "Habilidad", skipped: "Saltado", stopped: "Parada", succeeded: "Bien", system: "Sistema", team: "Equipo",
  test: "Prueba", tool_approval_required: "Pide permiso", turn_lifecycle: "Respuesta", ultra: "Sin límite",
  unhealthy: "No responde", unknown: "No se sabe", vault_access: "Uso de una clave", vault_change: "Cambio en las claves",
  vault_egress: "Clave enviada a su sitio", voice_call: "Llamada", watch: "Web vigilada", web_watch: "Web vigilada",
  webhook: "Webhook", work_log: "Trabajo", write: "Escribe", xhigh: "Muchísimo"
};

/** The owner's words for a value the daemon stores in English. */
export function say(value: string) {
  return own(names, value) ?? value.replaceAll("_", " ");
}

const roles: Readonly<Record<string, string>> = {
  "Main assistant · coordination, daily triage & voice": "Coordina al equipo, tu día y la voz",
  "Tech, data, expenses & automations": "Tecnología, datos, gastos y automatismos",
  "Documents, research, study & writing": "Documentos, estudio y escritura"
};

/** The role of a bot. The ones that come with the app are stored in English. */
export function roleName(title: string) {
  return own(roles, title) ?? title;
}

const templates: Readonly<Record<string, readonly [string, string]>> = {
  "voice-brain-dump": ["Vaciar la cabeza", "Convierte una nota de voz desordenada en tareas, huecos del calendario, borradores y cosas que recordar."],
  "morning-triage": ["Repaso de la mañana", "Junta el correo urgente y las citas de hoy, y deja borradores y huecos a falta de un sí."],
  "pre-meeting-briefing": ["Antes de una reunión", "Busca en correos y notas lo que haga falta y te lo deja en una ficha corta."],
  "deadline-radar": ["Radar de fechas", "Encuentra renovaciones, vuelos, entregas y vencimientos en correos y PDF."],
  "light-finance": ["Cuentas sencillas", "Lee tus tiques, los apunta en Gastos y te dice cómo vas con tu objetivo."],
  "read-later-queue": ["Para leer luego", "Hace una ficha de lectura con los PDF y enlaces que compartas."],
  "evening-checkin": ["Repaso de la noche", "Cierra el día con tus listas y el calendario, y ordena las notas."],
  "living-checklists": ["Listas vivas", "Lleva al día la compra, los viajes y los recados mientras habláis."],
  "study-mode": ["Estudiar y repasar", "Te hace preguntas o una hoja de repaso con tus PDF y notas."]
};

/** The name and summary of a skill that comes with the app. Unknown ones keep their own. */
export function templateText({ id, title, summary }: { id: string; title: string; summary: string }) {
  const [name, about] = own(templates, id) ?? [title, summary];
  return { title: name, summary: about };
}

export function presetName(label: string) {
  return label === "Custom Endpoint" ? "Otra dirección" : label.replace(" (Local)", "");
}

const reasons: readonly (readonly [RegExp, string])[] = [
  [/^Write or side-effecting tool requires explicit approval by default\.$/, "Cambia algo fuera de aquí, por eso te pregunta."],
  [/^Sandbox commands require explicit per-action approval/, "Ejecuta un programa en el ordenador, por eso te pregunta cada vez."],
  [/^Page buttons require explicit per-action approval/, "Los botones de un panel te preguntan cada vez."],
  [/^Routine changes require explicit per-action approval/, "Los cambios en las rutinas te preguntan siempre."],
  [/^Deleting an expense requires explicit per-action approval/, "Borrar un gasto te pregunta siempre."],
  [/^A routine always asks before it changes something\.$/, "Una rutina te pregunta siempre antes de cambiar algo."],
  [/^Links that the owner did not write/, "Ese enlace no lo escribiste tú, por eso te pregunta."],
  [/^Matched ask_first rule/, "Pediste que te preguntara antes de esto."]
];

/** Why a bot asks first. The daemon writes its reasons in English. */
export function reasonText(reason: string) {
  return reasons.find(([pattern]) => pattern.test(reason))?.[1] ?? reason;
}

const verbs: Readonly<Record<string, string>> = {
  SEND: "Enviar", REPLY: "Contestar", FORWARD: "Reenviar", CREATE: "Crear", ADD: "Añadir", INSERT: "Añadir", APPEND: "Añadir",
  UPDATE: "Cambiar", EDIT: "Cambiar", PATCH: "Cambiar", MODIFY: "Cambiar", MOVE: "Mover", RENAME: "Renombrar", COPY: "Copiar",
  DELETE: "Borrar", REMOVE: "Quitar", TRASH: "Tirar a la papelera", ARCHIVE: "Archivar", UPLOAD: "Subir", SHARE: "Compartir",
  MERGE: "Unir", CLOSE: "Cerrar", POST: "Publicar", SCHEDULE: "Programar", FETCH: "Leer", GET: "Leer", LIST: "Ver", FIND: "Buscar",
  SEARCH: "Buscar"
};
const nouns: Readonly<Record<string, string>> = {
  EMAIL: "un correo", EMAILS: "correos", MESSAGE: "un mensaje", MESSAGES: "mensajes", THREAD: "una conversación",
  DRAFT: "un borrador", EMAIL_DRAFT: "un borrador", EVENT: "una cita", EVENTS: "citas", CALENDAR: "un calendario",
  FILE: "un archivo", FILES: "archivos", FOLDER: "una carpeta", DOCUMENT: "un documento", SPREADSHEET: "una hoja de cálculo",
  SHEET: "una hoja", ROW: "una fila", ROWS: "filas", VALUES: "datos", RECORD: "un registro", RECORDS: "registros",
  ISSUE: "una incidencia", ISSUES: "incidencias", AN_ISSUE: "una incidencia", A_PULL_REQUEST: "un pull request",
  PULL_REQUEST: "un pull request", COMMENT: "un comentario", PAGE: "una página", TASK: "una tarea", LABEL: "una etiqueta",
  REPOSITORY: "un repositorio", BRANCH: "una rama", FLIGHTS: "vuelos", HOTELS: "hoteles", TICKETS: "billetes",
  PRODUCTS: "productos", BALANCE: "el saldo", WEATHER: "el tiempo"
};

/** What a tool does, when its name is a plain verb and thing, such as `SEND_EMAIL`. */
export function deedOf(action: string) {
  const [verb = "", ...rest] = action.toUpperCase().split("_");
  const thing = nouns[rest.join("_")];
  return verbs[verb] && thing ? verbs[verb] + " " + thing : undefined;
}

const states: Readonly<Record<string, string>> = {
  open: "Abierta", closed: "Cerrada", merged: "Unida", confirmed: "Confirmada", tentative: "Por confirmar", cancelled: "Cancelada",
  todo: "Por hacer", "to do": "Por hacer", "in progress": "En marcha", in_progress: "En marcha", done: "Hecha", completed: "Hecha"
};

export function stateName(status: string) {
  return own(states, status.toLowerCase()) ?? status;
}

const fieldNames: Readonly<Record<string, string>> = {
  title: "Título", summary: "Título", name: "Nombre", description: "Descripción", text: "Texto", content: "Texto", status: "Estado",
  start: "Empieza", start_datetime: "Empieza", start_time: "Empieza", end: "Termina", end_datetime: "Termina", end_time: "Termina",
  location: "Sitio", attendees: "Personas", calendar_id: "Calendario", event_id: "Cita", date: "Fecha", timezone: "Zona horaria",
  channel: "Canal", query: "Busca", max_results: "Cuántos", file_id: "Archivo", folder_id: "Carpeta", url: "Enlace",
  amount: "Importe", price: "Precio", currency: "Moneda", total: "Total", origin: "Desde", destination: "Hasta",
  departure_date: "Sale", return_date: "Vuelve", arrival_date: "Llega", due_date: "Vence", due: "Vence", created_at: "Creado", updated_at: "Cambiado",
  createdtime: "Creado", modifiedtime: "Cambiado", balance: "Saldo", state: "Estado", type: "Tipo", mimetype: "Tipo", size: "Tamaño",
  author: "De", owner: "Responsable", assignee: "Para", priority: "Prioridad", labels: "Etiquetas", email: "Correo", phone: "Teléfono", address: "Dirección",
  airline: "Compañía", duration: "Dura", rating: "Nota", organizer: "Organiza"
};

/** The owner's word for a field of an app, if it is a common one. */
export function fieldLabel(key: string): string | undefined {
  return own(fieldNames, key.replace(/\.date_?time$/i, "").toLowerCase());
}
