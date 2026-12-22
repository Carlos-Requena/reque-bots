import * as S from "@requena-bots/shared";
import type { governed } from "./governed.js";
import { fleet } from "./preview.js";
import { previewExpenses } from "./previewExpenses.js";

export type Controls = ReturnType<typeof governed>;

function collection<T extends { id: string }>(items: T[]) {
  const values = new Map(items.map((item) => [item.id, item]));
  function get(id: string) {
    const value = values.get(id);
    if (!value) throw new Error("Eso ya no está en la muestra.");
    return value;
  }
  function save(item: T) {
    values.set(item.id, item);
    return item;
  }
  return {
    get,
    save,
    list: async () => Array.from(values.values()),
    remove: async (id: string) => {
      values.delete(id);
    },
    update: (id: string, patch: Partial<T>) => save({ ...get(id), ...patch })
  };
}

async function scriptDigest({ language, source }: S.RoutineCodeScriptInput) {
  const bytes = new TextEncoder().encode(JSON.stringify({ language, source }));
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  return "sha256:" + Array.from(digest, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function previewRoutine(input: S.RoutineRecord) {
  const { codeScript } = input;
  return S.StoredRoutineRecordSchema.parse({
    ...input,
    codeScript: codeScript && { ...codeScript, scriptHash: await scriptDigest(codeScript) }
  });
}

function firstRun(clock: S.ClockSchedule) {
  return { timeZone: clock.timeZone, nextRunAtIso: S.nextClockRun(clock, new Date())?.toISOString() };
}

export async function previewToday(controls: Controls): Promise<S.TodaySnapshot> {
  const pages = await controls.pages();
  const time = Date.now();
  const recentNotifications = (["routine", "web_watch", "proactive", "routine", "web_watch", "routine"] as const)
    .map((kind, i) => ({
      id: "preview-" + i, kind, title: ["Informe semanal listo", "Han cambiado las fechas de envío", "Preguntas nuevas sobre la batería",
        "Resumen de prensa listo", "Preguntas frecuentes al día", "Lista del lanzamiento lista"][i] ?? kind,
      body: "Panel del lanzamiento", read: i >= 2, createdAtIso: new Date(time - i * 3600000).toISOString()
    }));
  return {
    generatedAtIso: new Date(time).toISOString(), unreadNotifications: 2,
    pendingApprovals: [], recentNotifications, activeWatches: [],
    activeRoutineCount: fleet.length, nextRoutineAtIso: new Date(time + 3600000).toISOString(),
    activitySeries: [12, 24, 18, 35, 28, 42, 32].map((sent, i) => ({
      label: new Date(time - (6 - i) * 86400000).toISOString().slice(0, 10),
      sent, received: [8, 11, 17, 13, 20, 26, 16][i] ?? 0
    })),
    notificationBreakdown: [{ kind: "routine", count: 3 }, { kind: "web_watch", count: 2 }, { kind: "proactive", count: 1 }],
    pinnedPages: pages.filter((page) => page.pinnedToToday),
    activeChecklists: pages.flatMap((page) => page.blocks.flatMap((block) =>
      block.kind === "checklist" && block.items.length && (page.pinnedToToday || block.items.some((i) => !i.done))
        ? [{ pageId: page.id, pageTitle: page.title, blockId: block.id, blockTitle: block.title,
            items: block.items, doneCount: block.items.filter((i) => i.done).length, totalCount: block.items.length }]
        : []))
  };
}

export function previewControls(): Controls {
  const now = () => new Date().toISOString();
  const uid = () => crypto.randomUUID();
  const dates = () => ({ createdAtIso: now(), updatedAtIso: now() });
  const zones = S.SandboxZoneSummarySchema.array().parse(
    S.DEFAULT_SANDBOX_ZONES.map((z, i) => ({
      ...z,
      status: i === 0 ? "running" : "hibernated",
      activeLocksCleared: 0
    }))
  );
  const zone = (id: string) => {
    const found = zones.find((z) => z.zoneId === id);
    if (!found) throw new Error("Esa zona no existe.");
    return found;
  };
  const secrets = collection<S.VaultSecretMetadata>([
    {
      id: "news",
      name: "API de noticias",
      allowedHosts: ["news.example.org"],
      injectionHeader: "authorization",
      injectionPrefix: "Bearer ",
      createdAtIso: now(),
      lastUsedAtIso: now()
    }
  ]);
  const servers = collection<S.McpServerRecord>([
    S.McpServerRecordSchema.parse({
      ...dates(),
      id: "briefs",
      name: "Sala de prensa",
      transport: "streamable_http",
      endpointUrl: "https://news.example.org/mcp",
      networkPolicy: "allowlist",
      allowedHosts: ["news.example.org"],
      enabled: true,
      vaultSecretId: "news",
      tools: [
        { name: "headlines", readOnlyHint: true },
        { name: "save_brief", destructiveHint: false }
      ]
    })
  ]);
  const hooks = collection<S.InferenceHookRecord>([
    {
      ...dates(),
      id: "review",
      consecutiveFailures: 0,
      lastProbeStatus: "healthy",
      lastProbeLatencyMs: 38,
      ...S.CreateInferenceHookRequestSchema.parse({
        name: "Revisar borradores",
        stage: "post_response",
        shadowMode: true,
        endpointUrl: "https://review.example.org/check"
      })
    }
  ]);
  const skills = collection<S.SkillRecord>([
    {
      ...dates(),
      id: "brief",
      scope: "team",
      title: "Resumen de la mañana",
      version: 3,
      isPublished: true,
      contentHash: "sha256:" + "c41f3d9b".repeat(8),
      whenToApply: "Antes de la reunión de la mañana",
      inputsAndAccess: "Titulares aprobados",
      stepsAndDecisionRules: "Junta las noticias parecidas. Deja las tres más importantes.",
      validation: "Comprueba la fuente y la fecha.",
      deliveryFormat: "Tres puntos en la sala del equipo",
      approvalActions: "Pregunta antes de compartirlo fuera."
    }
  ]);
  const routines = collection<S.RoutineRecord>(
    fleet.map((b) => ({
      ...dates(),
      id: b.id,
      botId: b.id,
      name: "Resumen del día",
      skillId: "brief",
      instructions: "Prepara las tres novedades más importantes de hoy.",
      enabled: true,
      triggers: [
        {
          id: uid(),
          routineId: b.id,
          enabled: true,
          createdAtIso: now(),
          kind: "schedule",
          intervalMinutes: 1440,
          nextRunAtIso: new Date(Date.now() + 86400000).toISOString()
        },
        { id: uid(), routineId: b.id, enabled: true, createdAtIso: now(), kind: "webhook" }
      ]
    }))
  );
  const pages = collection<S.PageRecord>(
    fleet.map((b) => ({
      ...dates(),
      id: b.id,
      botId: b.id,
      pinnedToToday: false,
      title: "Panel del lanzamiento",
      summary: "Las primeras 24 horas",
      version: 2,
      lastRefreshedAtIso: now(),
      comments: [],
      blocks: [
        {
          kind: "metric",
          id: "replies",
          label: "Respuestas",
          value: "42",
          delta: "+18 % hoy",
          tone: "positive"
        },
        {
          kind: "markdown",
          id: "intro",
          markdown: "Lo más preguntado\n- ¿Cuánto dura la batería?\n- ¿Cuándo empiezan los envíos?"
        },
        {
          kind: "table",
          id: "topics",
          columns: ["Tema", "Menciones"],
          rows: [
            ["Batería", "28"],
            ["Envíos", "14"]
          ]
        },
        {
          kind: "action_button",
          id: "run",
          label: "Preparar resumen",
          action: { kind: "run_routine", routineId: b.id }
        },
        {
          kind: "action_button",
          id: "news",
          label: "Mirar titulares",
          action: { kind: "invoke_mcp", serverId: "briefs", toolName: "headlines" }
        }
      ]
    }))
  );
  const weekdays = ["Lun", "Mar", "Mié", "Jue", "Vie", "Sáb", "Dom"];
  pages.save(S.PageRecordSchema.parse({
    ...dates(), id: "needs-you", botId: "azusa", title: "Te necesita", icon: "chart",
    pinnedToToday: true, version: 3, lastRefreshedAtIso: now(), comments: [],
    summary: "Dos tareas del lanzamiento esperan tu visto bueno. La gente pregunta sobre todo por los envíos y la batería.",
    blocks: [
      { id: "waiting", kind: "metric", label: "Te esperan", value: "2", delta: "Listas para revisar", tone: "warning" },
      { id: "replies", kind: "metric", label: "Respuestas", value: "142", delta: "+18 % esta semana", tone: "positive" },
      { id: "open", kind: "metric", label: "Por hacer", value: "2", delta: "2 de 4 hechas" },
      { id: "response", kind: "metric", label: "Tiempo de respuesta", value: "24m", delta: "8 min menos", tone: "positive" },
      { kind: "action_button", id: "digest", label: "Preparar resumen", description: "Resume las tres novedades del lanzamiento.",
        action: { kind: "run_routine", routineId: "azusa" } },
      { kind: "action_button", id: "news", label: "Mirar titulares", description: "Repasa lo último que ha salido en prensa.",
        action: { kind: "invoke_mcp", serverId: "briefs", toolName: "headlines" } },
      { kind: "checklist", id: "week", title: "Hecho esta semana", items: [
        { id: "copy", text: "Revisar la web", done: true },
        { id: "brief", text: "Escribir las notas del lanzamiento", done: true },
        { id: "faq", text: "Actualizar las preguntas de envíos", done: false },
        { id: "schedule", text: "Confirmar las fechas", done: false }
      ] },
      { id: "trend", kind: "chart", title: "Conversaciones", chartType: "combo",
        primaryLabel: "Respuestas", secondaryLabel: "Preguntas",
        series: [14, 22, 16, 27, 20, 18, 25].map((value, i) => ({ label: weekdays[i], value })),
        secondarySeries: [8, 10, 15, 13, 17, 9, 16].map((value, i) => ({ label: weekdays[i], value })) },
      { id: "topics", kind: "chart", title: "Preguntas por tema", chartType: "donut",
        series: [{ label: "Envíos", value: 39 }, { label: "Batería", value: 26 },
          { label: "Precio", value: 14 }, { label: "Otros", value: 9 }] },
      { id: "notes", kind: "markdown", title: "Notas", markdown: "Añadir las fechas de entrega antes del anuncio del viernes." }
    ]
  }));
  const history: S.RoutineRunRecord[] = [];
  function run(routineId: string, origin: S.RoutineRunOrigin) {
    const result: S.RoutineRunRecord = {
      id: uid(),
      routineId,
      origin,
      status: "succeeded",
      startedAtIso: now(),
      finishedAtIso: now(),
      sessionId: "preview"
    };
    history.unshift(result);
    return result;
  }
  for (const bot of fleet) run(bot.id, "schedule");
  const activity = new Map<string, S.ProactivityState>();
  function record(state: S.ProactivityState) {
    activity.set(state.botId, state);
    return state;
  }
  const signingSecret = () => "whsec_" + btoa("preview_" + uid().slice(0, 24));
  const webhookSecret = () => "whrt_" + uid().replaceAll("-", "");
  const result: S.McpInvocationOutcome = {
    status: "completed",
    toolClass: "read",
    traceparent: "00-" + "a".repeat(32) + "-" + "b".repeat(16) + "-01",
    result: { preview: "Siguen saliendo noticias del lanzamiento: 6 nuevas." }
  };
  function changePage(id: string, patch: S.PatchPageRequest) {
    return pages.save(
      S.PageRecordSchema.parse({
        ...pages.get(id),
        ...S.PatchPageRequestSchema.parse(patch),
        icon: patch.icon === null ? undefined : patch.icon ?? pages.get(id).icon,
        dataBinding: patch.dataBinding === null ? undefined : patch.dataBinding ?? pages.get(id).dataBinding,
        version: pages.get(id).version + 1,
        updatedAtIso: now()
      })
    );
  }
  return {
    sandboxes: async () => ({ runtime: { runtime: "orbstack", available: true, detail: "Ver" }, zones }),
    wake: async (id) => Object.assign(zone(id), { status: "running" as const }),
    hibernate: async (id) => Object.assign(zone(id), { status: "hibernated" as const }),
    updatePolicy: async (id, input) =>
      Object.assign(zone(id), S.UpdateSandboxPolicyRequestSchema.parse(input)),
    vaultSecrets: secrets.list,
    createSecret: async (input) => {
      const { value: _value, ...metadata } = S.CreateVaultSecretRequestSchema.parse(input);
      return secrets.save({ ...metadata, id: uid(), createdAtIso: now() });
    },
    rotateSecret: async (id, input) => {
      S.RotateVaultSecretRequestSchema.parse(input);
      return secrets.update(id, { rotatedAtIso: now() });
    },
    deleteSecret: secrets.remove,
    mcpServers: servers.list,
    createServer: async (input) =>
      servers.save(
        S.McpServerRecordSchema.parse({
          ...dates(),
          id: uid(),
          ...S.CreateMcpServerRequestSchema.parse(input)
        })
      ),
    patchServer: async (id, patch) =>
      servers.save(
        S.McpServerRecordSchema.parse({
          ...servers.get(id),
          ...patch,
          vaultSecretId:
            patch.vaultSecretId === null ? undefined : (patch.vaultSecretId ?? servers.get(id).vaultSecretId)
        })
      ),
    deleteServer: servers.remove,
    invokeTool: async () => result,
    hooks: hooks.list,
    createHook: async (input) => ({
      hook: hooks.save({
        ...dates(),
        id: uid(),
        consecutiveFailures: 0,
        ...S.CreateInferenceHookRequestSchema.parse(input)
      }),
      signingSecret: signingSecret()
    }),
    rotateHook: async (id) => ({ hook: hooks.get(id), signingSecret: signingSecret() }),
    patchHook: async (id, patch) =>
      hooks.save(S.InferenceHookRecordSchema.parse({ ...hooks.get(id), ...patch })),
    probeHook: async (id) => hooks.update(id, { lastProbeStatus: "healthy", lastProbeLatencyMs: 34 }),
    deleteHook: hooks.remove,
    skillTemplates: async () => {
      const records = await skills.list();
      return S.DAILY_SKILL_TEMPLATES.map((template) => ({
        ...template, installedSkillId: records.find((s) => s.syncedFromSkillId === "template:" + template.id)?.id
      }));
    },
    installSkillTemplate: async (id) => {
      const template = S.DAILY_SKILL_TEMPLATES.find((t) => t.id === id);
      if (!template) throw new Error("Falta la plantilla.");
      const syncedFromSkillId = "template:" + id;
      const existing = (await skills.list()).find((s) => s.syncedFromSkillId === syncedFromSkillId);
      const { summary: _summary, ...fields } = template;
      return existing ?? skills.save({
        ...fields, ...dates(), id: uid(), scope: "bot", syncedFromSkillId, version: 1,
        isPublished: false, contentHash: "sha256:" + "0".repeat(64)
      });
    },
    skills: skills.list,
    createSkill: async (input) =>
      skills.save({
        ...dates(),
        id: uid(),
        version: 1,
        isPublished: false,
        contentHash: "sha256:" + "0".repeat(64),
        ...S.CreateSkillRequestSchema.parse(input)
      }),
    patchSkill: async (id, patch) =>
      skills.save(
        S.SkillRecordSchema.parse({
          ...skills.get(id),
          ...S.PatchSkillRequestSchema.parse(patch),
          version: skills.get(id).version + 1
        })
      ),
    publishSkill: async (id) => skills.update(id, { isPublished: true }),
    unpublishSkill: async (id) => skills.update(id, { isPublished: false }),
    syncSkill: async (id, botId) =>
      skills.save({
        ...skills.get(id),
        scope: "bot",
        id: uid(),
        botId,
        isPublished: false,
        syncedFromSkillId: id
      }),
    deleteSkill: skills.remove,
    routines: async (botId) => (await routines.list()).filter((r) => !botId || r.botId === botId),
    createRoutine: async (input) =>
      routines.save(
        await previewRoutine({
          ...dates(),
          id: uid(),
          triggers: [],
          ...S.CreateRoutineRequestSchema.parse(input)
        })
      ),
    patchRoutine: async (id, input) => {
      const current = routines.get(id);
      const patch = S.PatchRoutineRequestSchema.parse(input);
      return routines.save(
        await previewRoutine({
          ...current,
          name: patch.name ?? current.name,
          instructions: patch.instructions ?? current.instructions,
          enabled: patch.enabled ?? current.enabled,
          executionMode: patch.executionMode ?? current.executionMode,
          skillId: patch.skillId === null ? undefined : (patch.skillId ?? current.skillId),
          reads: patch.reads === null ? undefined : (patch.reads ?? current.reads),
          codeScript: patch.codeScript === null ? undefined : (patch.codeScript ?? current.codeScript)
        })
      );
    },
    compileRoutineCode: async (id, input) => {
      routines.get(id);
      const { language } = S.CompileRoutineCodeRequestSchema.parse(input);
      const source = {
        node: 'console.log("Preview output");',
        python: 'print("Preview output")',
        sh: 'echo "Preview output"'
      }[language];
      return S.RoutineCodeDraftSchema.parse({
        language,
        source,
        scriptHash: await scriptDigest({ language, source }),
        notes: "Es de muestra. Conecta tu Mac para que escriba uno de verdad."
      });
    },
    deleteRoutine: routines.remove,
    addTrigger: async (id, input) => {
      const trigger = S.RoutineTriggerRecordSchema.parse({
        ...S.CreateRoutineTriggerRequestSchema.parse(input),
        id: uid(),
        routineId: id,
        createdAtIso: now(),
        ...(input.kind === "schedule" ? { nextRunAtIso: now() } : {}),
        ...(input.kind === "clock" ? firstRun({ ...input, timeZone: input.timeZone ?? S.localTimeZone() }) : {})
      });
      routines.update(id, { triggers: [...routines.get(id).triggers, trigger] });
      return { trigger, webhookSecret: input.kind === "webhook" ? webhookSecret() : undefined };
    },
    rotateTrigger: async (id, tid) => {
      const trigger = routines.get(id).triggers.find((t) => t.id === tid);
      if (!trigger) throw new Error("Falta cuándo hacerla.");
      return { trigger, webhookSecret: webhookSecret() };
    },
    deleteTrigger: async (id, tid) => {
      routines.update(id, { triggers: routines.get(id).triggers.filter((t) => t.id !== tid) });
    },
    runs: async (id) => history.filter((r) => r.routineId === id).slice(0, 20),
    testRoutine: async (id) => run(id, "test"),
    tickRoutines: async () => ({ tickedAtIso: now(), started: [], rateLimited: [] }),
    setProactivity: async (botId, enabled) => record({ botId, enabled }),
    rejectProactivity: async (botId) => record({ botId, enabled: false, rejectedAtIso: now() }),
    tickProactivity: async ({ botId = "", candidateActions }) => {
      const enabled = activity.get(botId)?.enabled;
      return {
        tickedAtIso: now(),
        bots: [
          {
            botId,
            status: enabled ? "evaluated" : "skipped",
            calls: enabled
              ? candidateActions.map(({ serverId, toolName }) => ({
                  serverId,
                  toolName,
                  toolCallId: uid(),
                  status: "completed" as const
                }))
              : []
          }
        ]
      };
    },
    ...previewExpenses(),
    pages: async (botId) => (await pages.list()).reverse().filter((p) => !botId || p.botId === botId),
    page: async (id) => pages.get(id),
    createPage: async (input) =>
      pages.save({
        ...dates(),
        id: uid(),
        version: 1,
        lastRefreshedAtIso: now(),
        comments: [],
        ...S.CreatePageRequestSchema.parse(input)
      }),
    patchPage: async (id, patch) => changePage(id, patch),
    togglePageChecklist: async (id, { blockId, itemId, done }) => changePage(id, {
      blocks: pages.get(id).blocks.map((block) => block.kind === "checklist" && block.id === blockId
        ? { ...block, items: block.items.map((item) => item.id === itemId ? { ...item, done } : item) }
        : block)
    }),
    refreshPage: async (id) => pages.update(id, { lastRefreshedAtIso: now() }),
    deletePage: pages.remove,
    commentBlock: async (id, blockId, input) => {
      const { updatedBlock, comment, author } = S.CommentOnPageBlockRequestSchema.parse(input);
      const page = pages.get(id);
      if (updatedBlock)
        changePage(id, { blocks: page.blocks.map((b) => (b.id === blockId ? updatedBlock : b)) });
      return pages.update(id, {
        comments: [
          ...page.comments,
          { id: uid(), blockId, comment, author, replacedBlock: !!updatedBlock, createdAtIso: now() }
        ]
      });
    },
    triggerBlock: async (id, blockId) => {
      const block = pages.get(id).blocks.find((b) => b.id === blockId);
      if (block?.kind !== "action_button") throw new Error("Elige una acción.");
      return block.action.kind === "run_routine"
        ? { kind: "run_routine", run: run(block.action.routineId, "page") }
        : { kind: "invoke_mcp", sessionId: uid(), turnId: uid(), toolCallId: uid(), outcome: result };
    }
  };
}
