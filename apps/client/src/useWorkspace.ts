import { defaultCharacterSelection, useResolvedCharacter, type CharacterSelection } from "./avatar/characterSchedule.js";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  type MessageRecord,
  type ApprovalUserAction,
  type BotProfile,
  type Effort,
  type GeneratedFileRecord,
  type BotPatch,
  type BotVisualMood,
  type NotificationRecord,
  type PendingApprovalRecord,
  type ProviderHealthStatus,
  type ProactivityState,
  type RalseiAppearanceConfig,
  type SessionRecord,
  type SubscriptionProvider,
  type ChatStreamEvent,
  type TodaySnapshot,
  type VoiceReplyRequest
} from "@requena-bots/shared";
import {
  canDecide,
  daemonClient,
  DaemonError,
  desktopConnection,
  type Scheduler,
  type Connection,
  type Daemon
} from "./daemonClient.js";
import {
  applyEvent,
  cleanLegacyVoiceText,
  cleanMessage,
  mergeSessions,
  mergeStored,
  resumeConversation,
  conversation,
  groupRequest,
  previewGroup,
  localMessage,
  localSession,
  sampleConversation,
  type Conversation
} from "./conversation.js";
import {
  characters,
  isCharacter,
  presets,
  readAvatar,
  readVideoCharacterSelection,
  saveVideoCharacterSelection,
  readPalette,
  saveAvatar,
  savePalette,
  type AvatarStyle,
  type Character
} from "./preferences.js";
import { encodeFiles, previewAttachment } from "./attachments.js";
import { previewControls, previewToday } from "./previewControls.js";
import { markdownSnippet } from "./ChatMarkdown.js";
import { findingBody, findingTitle, roleName } from "./labels.js";
import { fleet, primary, updateTokens } from "./preview.js";

export const providers = { codex: "Codex", claude: "Claude", antigravity: "Antigravity" };

export function describe(error: unknown) {
  if (error instanceof TypeError || error instanceof DOMException)
    return "No llego a tu Mac. Revisa la conexión en Ajustes.";
  if (error instanceof Error && error.name === "ZodError")
    return "Hay datos que no se entienden. Revisa que tu Mac esté actualizado.";
  return error instanceof Error ? error.message : "Algo ha fallado. Prueba otra vez.";
}

export function latest(sessions: SessionRecord[], botId: string) {
  return sessions.find(
    ({ isGroupChat, botIds, sessionKind }) => sessionKind === "chat" && !isGroupChat && botIds.includes(botId)
  );
}

export function messageSnippet(message: MessageRecord) {
  if (message.role === "assistant") return markdownSnippet(cleanLegacyVoiceText(message.content));
  return message.content.slice(0, 200);
}

/** The last thing that somebody said. What tools return is not for a list of chats. */
export function lastSaid(messages: readonly MessageRecord[]) {
  return messages.findLast(({ role }) => role === "user" || role === "assistant");
}

export interface SendOptions {
  files?: File[];
  voice?: VoiceReplyRequest;
  onEvent?: (event: ChatStreamEvent) => void;
  signal?: AbortSignal;
}

/**
 * Where a call speaks. The session appears with the first message if the bot had none. Its turns go to
 * the bot of the call, whatever chat is open, and leave the app free.
 */
export interface CallTarget {
  readonly botId: string;
  session: SessionRecord | undefined;
}

export interface CallTurnOptions {
  voice: VoiceReplyRequest;
  onEvent: (event: ChatStreamEvent) => void;
  opened: (session: SessionRecord) => void;
  signal: AbortSignal;
}

interface WorkspaceData {
  api: Daemon | null;
  scheduler: Scheduler;
  connected?: Connection;
  bots: BotProfile[];
  selections: Map<string, CharacterSelection>;
  portraits: Set<string>;
  variants: Map<string, AvatarStyle>;
  palettes: Map<string, Partial<Record<Character, RalseiAppearanceConfig>>>;
  sessions: SessionRecord[];
  providers: ProviderHealthStatus[];
  approvals: PendingApprovalRecord[];
  today?: TodaySnapshot | undefined;
  todayError?: string;
  notify?: boolean;
  files: GeneratedFileRecord[];
  filesError: string;
  loadingFiles: boolean;
  selected: string;
  current: Conversation | null;
  sampleGroup?: Conversation;
  activity: Map<string, ProactivityState>;
  routineRevision?: number;
  expenseRevision?: number;
}

export function preferenceStorage() {
  try {
    return localStorage;
  } catch {
    return { getItem: () => null };
  }
}

function avatarPreferences(profiles: BotProfile[], local: boolean) {
  const storage = preferenceStorage();
  const selections = new Map<string, CharacterSelection>();
  const portraits = new Set<string>();
  const variants = new Map<string, AvatarStyle>();
  const palettes = new Map<string, Partial<Record<Character, RalseiAppearanceConfig>>>();
  const bots = profiles.map((bot) => {
    const { variant, appearance, portrait } = readAvatar(storage, bot.id);
    selections.set(bot.id, readVideoCharacterSelection(storage, bot.id));
    if (portrait) portraits.add(bot.id);
    variants.set(bot.id, variant);
    const saved: Partial<Record<Character, RalseiAppearanceConfig>> = {};
    for (const character of characters) saved[character] = readPalette(storage, bot.id, character);
    palettes.set(bot.id, saved);
    return local && appearance ? { ...bot, appearance } : bot;
  });
  return { variants, palettes, bots, selections, portraits };
}

function preview(): WorkspaceData {
  const { thread, approval } = sampleConversation();
  const sampleGroup = previewGroup();
  return {
    api: null,
    scheduler: null,
    ...avatarPreferences(fleet, true),
    sessions: [thread.session, sampleGroup.session],
    sampleGroup,
    files: [],
    filesError: "",
    loadingFiles: false,
    activity: new Map(),
    providers: [],
    approvals: [approval],
    selected: primary.id,
    current: thread
  };
}

async function live(api: Daemon, previous: string): Promise<WorkspaceData> {
  const { providers, scheduler } = await api.health();
  const [bots, sessions, approvals] = await Promise.all([api.bots(), api.sessions(), api.approvals()]);
  const selected = bots.find((b) => b.id === previous)?.id ?? bots[0]?.id;
  if (!selected) throw new Error("Tu Mac no tiene ningún bot.");
  const session = latest(sessions, selected);
  const detail = session && (await api.session(session.id));
  return {
    api,
    files: [],
    filesError: "",
    loadingFiles: false,
    activity: new Map(),
    providers,
    scheduler,
    ...avatarPreferences(bots, false),
    sessions,
    approvals,
    selected,
    current: detail ? conversation(detail.session, detail.messages) : null
  };
}

function replaceSession(sessions: SessionRecord[], session: SessionRecord) {
  if (session.sessionKind !== "chat") return sessions;
  return [session, ...sessions.filter((s) => s.id !== session.id)];
}

export function effortKey(url: string, bot: BotProfile) {
  return JSON.stringify([url, bot.id, bot.provider, bot.providerEndpointId, bot.modelHint]);
}

export function useWorkspace(connection: Connection, inspectingApprovals: boolean) {
  const [demo] = useState(previewControls);
  const [data, setData] = useState(preview);
  const [connecting, setConnecting] = useState(true);
  const [connectionError, setConnectionError] = useState("");
  const [busy, setBusy] = useState(false);
  const [turn, setTurn] = useState<AbortController | null>(null);
  const [talking, setTalking] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [snippets, setSnippets] = useState(new Map<string, string>());
  const [decidingId, setDeciding] = useState<string | null>(null);
  const deciding = decidingId !== null;
  const localFiles = useRef(new Map<string, File>());
  const cache = useRef(new Map<string, Conversation>());
  const revision = useRef(0);
  const { api, current, sessions, bots, selected, approvals } = data;
  const bot = bots.find((b) => b.id === selected) ?? primary;
  const session = current?.session;
  const [efforts, setEfforts] = useState(new Map<string, Effort>());
  const modelKey = effortKey(connection.url, bot);
  const effort = session?.isGroupChat || bot.providerEndpointId ? undefined : efforts.get(modelKey);
  function setEffort(value: Effort | undefined) {
    setEfforts((old) => {
      const next = new Map(old);
      if (value) next.set(modelKey, value);
      else next.delete(modelKey);
      return next;
    });
  }
  const pending = approvals.filter((item) => item.sessionId === session?.id);
  const mood: BotVisualMood = pending.some((item) => item.botId === selected)
    ? "waiting_approval"
    : current?.mood === "waiting_approval" ? "idle" : (current?.mood ?? "idle");
  const provider = data.providers.find((p) => p.provider === bot.provider);

  useEffect(() => {
    const controller = new AbortController();
    setConnecting(true);
    setEfforts(new Map());
    setError("");
    setConnectionError("");
    void desktopConnection(connection)
      .then(async (connected) => {
        if (controller.signal.aborted) return;
        const result = await live(daemonClient(connected, controller.signal), selected);
        if (controller.signal.aborted) return;
        cache.current.clear();
        localFiles.current.clear();
        setSnippets(new Map());
        setData({ ...result, connected });
      })
      .catch((failure: unknown) => {
        if (controller.signal.aborted) return;
        setConnectionError(describe(failure));
        if (api) {
          cache.current.clear();
          setSnippets(new Map());
          setData(preview());
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setConnecting(false);
      });
    return () => controller.abort();
  }, [connection]);

  const filesRevision = useRef(0);
  const refreshFiles = useCallback(async () => {
    if (!api) return;
    const version = ++filesRevision.current;
    setData((d) => d.api === api ? { ...d, loadingFiles: true, filesError: "" } : d);
    try {
      const files = await api.files();
      if (version === filesRevision.current)
        setData((d) => d.api === api ? { ...d, files, loadingFiles: false } : d);
    } catch (failure) {
      if (version !== filesRevision.current) return;
      const expired = failure instanceof DaemonError && failure.status === 401;
      setData((d) => d.api === api ? {
        ...d, files: expired ? [] : d.files, filesError: describe(failure), loadingFiles: false
      } : d);
    }
  }, [api]);

  useEffect(() => {
    void refreshFiles();
  }, [refreshFiles]);

  async function downloadFile(id: string) {
    if (!api) throw new Error("Conecta tu Mac para descargar archivos.");
    return api.downloadFile(id);
  }

  async function deleteFile(id: string) {
    if (!api) return;
    try {
      setError("");
      await api.deleteFile(id);
      setData((d) => d.api === api ? { ...d, files: d.files.filter((file) => file.id !== id) } : d);
      void refreshFiles();
    } catch (failure) {
      setError(describe(failure));
    }
  }

  async function refreshApprovals(client: Daemon, pollActive?: () => boolean) {
    const version = ++revision.current;
    try {
      const approvals = await client.approvals();
      if (revision.current !== version || (pollActive && !pollActive())) return;
      setData((d) => d.api === client ? { ...d, approvals } : d);
      if (pollActive) setConnectionError("");
    } catch (failure) {
      if (pollActive?.() && revision.current === version) setConnectionError(describe(failure));
    }
  }

  const todayRevision = useRef(0);
  const previous = useRef<TodaySnapshot | undefined>(undefined);
  const refreshToday = useCallback(async (inboxOnly = false) => {
    const version = ++todayRevision.current;
    const approvalVersion = revision.current;
    try {
      if (api && inboxOnly && previous.current) {
        const { notifications, unread } = await api.notifications();
        if (version !== todayRevision.current) return;
        setData((d) => d.api === api && d.today ? {
          ...d, today: { ...d.today, recentNotifications: notifications, unreadNotifications: unread }
        } : d);
        return true;
      }
      const today = api ? await api.today() : await previewToday(demo);
      if (version !== todayRevision.current) return;
      const sync = api && revision.current === approvalVersion;
      setData((d) => d.api === api ? {
        ...d, today, todayError: "", approvals: sync ? today.pendingApprovals : d.approvals
      } : d);
      if (api) setConnectionError("");
      return true;
    } catch (failure) {
      if (version !== todayRevision.current) return;
      setData((d) => d.api === api ? {
        ...d, todayError: describe(failure),
        today: failure instanceof DaemonError && failure.status === 401 ? undefined : d.today
      } : d);
      return false;
    }
  }, [api, demo]);

  function setNotify(enabled: boolean) {
    setData((d) => d.api === api ? { ...d, notify: enabled } : d);
  }
  useEffect(() => {
    const last = previous.current;
    previous.current = data.today;
    if (!last || !data.notify || !data.today || typeof Notification === "undefined") return;
    const feed = data.today.recentNotifications;
    const known = new Set(last.recentNotifications.map((item) => item.id));
    const firstKnown = feed.findIndex((item) => known.has(item.id));
    const fresh = feed.slice(0, firstKnown < 0 ? feed.length : firstKnown).find((item) => !item.read);
    if (!fresh) return;
    try {
      if (Notification.permission === "granted") new Notification(findingTitle(fresh), { tag: fresh.id });
    } catch {
      setNotify(false);
      setError("Este aparato no puede avisarte. Lo tienes todo en Hoy.");
    }
  }, [data.today]);

  const findings = useRef<{ api: Daemon; ids: ReadonlySet<string> }>(undefined);
  const [behind, setBehind] = useState<ReadonlyMap<string, string>>(new Map());
  useEffect(() => {
    const feed = data.today?.recentNotifications;
    const before = findings.current;
    findings.current = api && feed ? { api, ids: new Set(feed.map((item) => item.id)) } : undefined;
    if (!api || !feed) return;
    const isNew = (item: NotificationRecord) => before?.api === api ? !before.ids.has(item.id) :
      item.createdAtIso >= (sessions.find((known) => known.id === item.sessionId)?.updatedAtIso ?? "");
    const fresh = feed.filter((item) => item.kind === "routine" && item.sessionId && isNew(item));
    if (!fresh.length) return;
    setSnippets((old) => {
      const next = new Map(old);
      for (const { sessionId, body } of fresh.toReversed()) if (sessionId) next.set(sessionId, markdownSnippet(findingBody(body)));
      return next;
    });
    void api.sessions().then((read) => {
      setData((d) => d.api === api ? { ...d, sessions: mergeSessions(d.sessions, read), routineRevision: (d.routineRevision ?? 0) + 1 } : d);
      setBehind((old) => new Map([...old, ...fresh.flatMap(({ id, sessionId }) => sessionId ? [[sessionId, id] as const] : [])]));
    }).catch(() => {
      findings.current = before;
    });
  }, [api, data.today]);
  const openId = session?.id ?? (current ? undefined : latest(sessions, selected)?.id);
  const answering = busy || connecting || deciding || (talking !== null && talking === openId);
  const arrived = openId && behind.get(openId);
  useEffect(() => {
    if (!api || !openId || !arrived || answering) return;
    let active = true;
    void api.session(openId).then((detail) => {
      if (!active) return;
      setData((d) => {
        if (d.api !== api || (d.current && d.current.session.id !== openId)) return d;
        if (!d.current) return d.selected === selected ? { ...d, current: conversation(detail.session, detail.messages) } : d;
        return { ...d, current: { ...d.current, session: detail.session, messages: mergeStored(d.current.messages, detail.messages) } };
      });
      setBehind((old) => new Map([...old].filter(([id]) => id !== openId)));
    }).catch(() => undefined);
    return () => {
      active = false;
    };
  }, [api, arrived, openId, answering, selected, data.today]);

  useEffect(() => {
    if (connecting) return;
    let active = true;
    const poll = async (initial: boolean) => {
      if (document.hidden && !data.notify) return;
      const inboxOnly = !initial && !inspectingApprovals;
      if (inboxOnly && api) void refreshApprovals(api, () => active);
      const loaded = await refreshToday(inboxOnly);
      if (loaded === false && active && api && inspectingApprovals) void refreshApprovals(api, () => active);
    };
    void poll(true);
    const update = () => void poll(false);
    const timer = window.setInterval(update, 15000);
    window.addEventListener("focus", update);
    return () => {
      active = false;
      clearInterval(timer);
      todayRevision.current++;
      window.removeEventListener("focus", update);
    };
  }, [api, connecting, inspectingApprovals, refreshToday, data.notify]);

  useEffect(() => {
    if (!api || connecting) return;
    const timer = window.setInterval(() => {
      if (!document.hidden)
        void api
          .health()
          .then(({ scheduler }) => setData((d) => (d.api === api ? { ...d, scheduler } : d)))
          .catch(() => setData((d) => (d.api === api ? { ...d, scheduler: null } : d)));
    }, 30000);
    return () => clearInterval(timer);
  }, [api, connecting]);

  useEffect(() => {
    if (!api || connecting || busy) return;
    let active = true;
    const visible = bots
      .slice(2)
      .map((b) => latest(sessions, b.id))
      .filter((s) => s && !snippets.has(s.id));
    async function load(client: Daemon) {
      for (const item of visible) {
        if (!active || !item) return;
        const detail = await client.session(item.id).catch(() => null);
        const message = detail && lastSaid(detail.messages);
        if (active && message) setSnippets((old) => old.has(item.id) ? old : new Map(old).set(item.id, messageSnippet(message)));
      }
    }
    void load(api);
    return () => {
      active = false;
    };
  }, [api, connecting, bots, sessions, busy]);

  useEffect(() => {
    if (current?.mood !== "happy") return;
    const timer = window.setTimeout(
      () => setData((d) => (d.current === current ? { ...d, current: { ...current, mood: "idle" } } : d)),
      2200
    );
    return () => clearTimeout(timer);
  }, [current]);

  async function run(task: () => Promise<void>) {
    if (busy || connecting) return false;
    setBusy(true);
    setError("");
    try {
      await task();
      return true;
    } catch (failure) {
      setError(describe(failure));
      return false;
    } finally {
      setBusy(false);
    }
  }
  function show(next: Conversation | null, id = selected) {
    if (current && !api) cache.current.set(current.session.id, current);
    setData((d) => ({
      ...d,
      selected: id,
      current: next,
      sessions: next ? replaceSession(d.sessions, next.session) : d.sessions
    }));
  }
  function select(id: string, target = latest(sessions, id)) {
    return run(async () => {
      if (!target) {
        show(null, id);
        return;
      }
      if (!api && target.id === session?.id) {
        show(current, id);
        return;
      }
      const detail = api && (await api.session(target.id));
      const next = detail
        ? conversation(detail.session, detail.messages)
        : (cache.current.get(target.id) ??
          (data.sampleGroup?.session.id === target.id ? data.sampleGroup : null));
      show(next, next?.session.isGroupChat ? (next.speaker ?? id) : id);
    });
  }
  function createGroup(ids: string[], title: string) {
    return run(async () => {
      const request = groupRequest(ids, title);
      const first = request.botIds[0];
      if (!first) return;
      const next = api
        ? await api.createSession(request.botIds, undefined, request.title)
        : {
            ...localSession(first, request.title ?? "Sala"),
            botIds: request.botIds,
            isGroupChat: true
          };
      show(conversation(next), first);
    });
  }
  async function create(signal?: AbortSignal, target = bot) {
    const next = api ? await api.createSession([target.id], signal) : localSession(target.id, target.name);
    const thread = conversation(next);
    show(thread, target.id);
    return thread;
  }
  function context(action: "compact" | "reset" | "new", target = bot) {
    return run(async () => {
      if (action === "new") {
        await create(undefined, target);
        return;
      }
      if (!current) return;
      const previous = current.session;
      const compact = action === "compact";
      const result = api
        ? compact
          ? await api.compact(previous.id)
          : { session: await api.reset(previous.id), compacted: false }
        : {
            session: {
              ...previous,
              activeTokens: updateTokens(previous.activeTokens, compact ? "compact" : "new"),
              compactionCount: previous.compactionCount + Number(compact)
            },
            compacted: compact
          };
      show({
        ...current,
        session: result.session,
        notice: !compact
          ? "Contexto vacío. La conversación y la memoria siguen ahí"
          : result.compacted
            ? "He resumido lo anterior"
            : "No hay nada que resumir"
      });
    });
  }
  function receive(id: string | undefined, event: ChatStreamEvent, resumed?: PendingApprovalRecord) {
    const approval = event.type === "approval_required" || event.type === "tool_approval_required"
      ? event.approval : undefined;
    if (resumed || approval) revision.current++;
    const created = event.type === "tool_result" && event.status === "completed" && (event.kind === "routine_create" || event.kind === "routine_change");
    const spent = event.type === "tool_result" && event.status === "completed" && event.kind.startsWith("expense_") && event.kind !== "expense_query";
    if (event.type === "tool_result" && event.status === "completed" &&
      (event.kind === "file_create" || event.kind === "delegate_to_bot" || event.kind === "ask_bot") &&
      event.message.actionKind === event.kind) void refreshFiles();
    if (event.type === "turn_completed")
      setSnippets((old) => new Map(old).set(event.sessionId, messageSnippet(event.message)));
    if (event.type === "error" && id !== session?.id) setError(event.message);
    setData((d) => {
      if (d.api !== api) return d;
      const routineRevision = (d.routineRevision ?? 0) + Number(created);
      const expenseRevision = (d.expenseRevision ?? 0) + Number(spent);
      let approvals = resumed ? d.approvals.filter((a) => a.id !== resumed.id) : d.approvals;
      if (approval) approvals = [approval, ...approvals.filter((a) => a.id !== approval.id)];
      if (!d.current || d.current.session.id !== id) return { ...d, approvals, routineRevision, expenseRevision };
      const current = applyEvent(resumed ? resumeConversation(d.current, resumed) : d.current, event);
      return {
        ...d, approvals, routineRevision, expenseRevision, current,
        selected: current.speaker ?? d.selected,
        sessions: event.type === "turn_completed" ? replaceSession(d.sessions, current.session) : d.sessions
      };
    });
  }
  async function refreshCompacted(client: Daemon, id: string, signal: AbortSignal) {
    const detail = await client.session(id, signal);
    setData((d) =>
      d.api === client && d.current?.session.id === id
        ? {
            ...d,
            current: { ...d.current, session: detail.session, messages: detail.messages.map(cleanMessage) },
            sessions: replaceSession(d.sessions, detail.session)
          }
        : d
    );
  }
  function send(
    text: string,
    accepted: () => void,
    options: SendOptions = {}
  ) {
    return run(async () => {
      if (!api) {
        const thread = current ?? (await create());
        const sessionId = thread.session.id;
        const ask = localMessage(sessionId, text);
        if (options.files?.length) {
          ask.attachments = await Promise.all(options.files.map(async (file) => {
            const attachment = await previewAttachment(file);
            localFiles.current.set(attachment.id, file);
            return attachment;
          }));
        }
        const speaker =
          bots
            .filter((b) => thread.session.botIds.includes(b.id))
            .map((b) => ({ bot: b, index: text.toLowerCase().indexOf("@" + b.name.toLowerCase()) }))
            .filter((b) => b.index >= 0)
            .sort((a, b) => a.index - b.index)[0]?.bot ?? bot;
        const reply = localMessage(
          sessionId,
          "Soy " + speaker.name + ", de muestra. Conecta tu Mac en Ajustes y te contesto de verdad.",
          speaker.id
        );
        accepted();
        show(
          {
            ...thread,
            messages: [...thread.messages, ask, reply],
            speaker: speaker.id,
            mood: "happy",
            session: {
              ...thread.session,
              activeTokens: updateTokens(
                thread.session.activeTokens,
                ask.estimatedTokens + reply.estimatedTokens
              )
            }
          },
          speaker.id
        );
        setSnippets((old) => new Map(old).set(sessionId, messageSnippet(reply)));
        return;
      }
      const controller = new AbortController();
      setTurn(controller);
      let started = false;
      let compacted = false;
      let sessionId = session?.id;
      try {
        const attachments = options.files?.length ? await encodeFiles(options.files) : undefined;
        sessionId ??= (await create(controller.signal)).session.id;
        await api.send(
          sessionId,
          selected,
          text,
          (event) => {
            options.onEvent?.(event);
            if (event.type === "turn_started" && !started) {
              started = true;
              accepted();
            }
            if (event.type === "compaction_triggered") compacted = true;
            receive(sessionId, event);
          },
          options.signal ? AbortSignal.any([controller.signal, options.signal]) : controller.signal,
          session?.botIds ?? [selected],
          effort,
          options.voice,
          attachments
        );
        if (compacted) await refreshCompacted(api, sessionId, controller.signal);
      } catch (failure) {
        const stopped = controller.signal.aborted || options.signal?.aborted === true;
        if (!sessionId) {
          if (!stopped) throw failure;
          return;
        }
        setData((d) =>
          !d.current || d.current.session.id !== sessionId
            ? d
            : {
                ...d,
                current: {
                  ...d.current,
                  mood: stopped ? "idle" : "error",
                  status: "",
                  delta: "",
                  error: stopped ? "" : describe(failure),
                  notice: stopped
                    ? "Has parado. Puede que tu Mac termine igualmente esta respuesta."
                    : d.current.notice
                }
              }
        );
        if (!stopped && failure instanceof TypeError) setConnectionError(describe(failure));
      } finally {
        setTurn(null);
      }
    });
  }
  async function callTurn(target: CallTarget, text: string, { voice, onEvent, opened, signal }: CallTurnOptions) {
    if (!api) throw new Error("Conecta con tu Mac para llamar.");
    if (!target.session) {
      const created = await api.createSession([target.botId], signal);
      target.session = created;
      opened(created);
      setData((d) => d.api !== api ? d : {
        ...d, sessions: replaceSession(d.sessions, created),
        ...(d.selected === target.botId && !d.current && { current: conversation(created) })
      });
    }
    const { id, botIds } = target.session;
    const callee = bots.find((item) => item.id === target.botId) ?? bot;
    let compacted = false;
    setTalking(id);
    try {
      await api.send(id, target.botId, text, (event) => {
        if (event.type === "compaction_triggered") compacted = true;
        onEvent(event);
        receive(id, event);
      }, signal, botIds, callee.providerEndpointId ? undefined : efforts.get(effortKey(connection.url, callee)), voice);
      if (compacted) await refreshCompacted(api, id, signal);
    } catch (failure) {
      if (!signal.aborted) throw failure;
      setData((d) => d.current?.session.id !== id ? d :
        { ...d, current: { ...d.current, mood: "idle", status: "", delta: "" } });
    } finally {
      setTalking((old) => old === id ? null : old);
    }
  }
  async function decide(
    record: PendingApprovalRecord,
    action: ApprovalUserAction,
    onEvent?: (event: ChatStreamEvent) => void
  ): Promise<"decided" | "stopped"> {
    if (busy || deciding || connecting || !canDecide(record, action))
      throw new Error("Ahora no puedes decidir esto.");
    setDeciding(record.id);
    setError("");
    try {
      if (api && action !== "deny" && !record.isBackgroundRoutine && !record.isProactiveBackground) {
        const controller = new AbortController();
        setTurn(controller);
        setBusy(true);
        let resumed = false;
        let compacted = false;
        try {
          const members = sessions.find((item) => item.id === record.sessionId)?.botIds;
          await api.resumeApproval(record.sessionId, record.id, action, (event) => {
            onEvent?.(event);
            if (event.type === "compaction_triggered") compacted = true;
            receive(record.sessionId, event, resumed ? undefined : record);
            resumed = true;
          }, controller.signal, { turnId: record.turnId, botId: record.botId, ...(members && { members }) });
          if (compacted && record.sessionId === session?.id)
            await refreshCompacted(api, record.sessionId, controller.signal);
          return controller.signal.aborted ? "stopped" : "decided";
        } catch (failure) {
          if (!resumed) await refreshApprovals(api);
          const stopped = controller.signal.aborted;
          if (stopped || resumed) {
            setData((d) => d.current?.session.id === record.sessionId ? {
              ...d,
              current: { ...d.current, mood: "idle", delta: "", status: "",
                error: stopped ? "Parado. Vuelve a cargar el chat para ver cómo quedó." : "" }
            } : d);
            if (stopped) return "stopped";
            throw new Error("Se ha cortado. Vuelve a cargar el chat para ver cómo quedó.", { cause: failure });
          }
          if (!(failure instanceof DaemonError) || failure.status !== 409 ||
            failure.message !== "No paused turn is waiting for this approval.") throw failure;
        } finally {
          setTurn(null);
          setBusy(false);
        }
      }
      if (api) await api.decide(record, action);
      revision.current++;
      setData((d) => ({
        ...d,
        approvals: d.approvals.filter((a) => a.id !== record.id),
        current: d.current?.session.id === record.sessionId
          ? {
              ...d.current,
              notice: action === "deny" ? "Denegado" : action === "allow_once" ? "Permitido una vez" : "Permitido siempre",
              mood: d.current.mood === "waiting_approval" ? "idle" : d.current.mood
            }
          : d.current
      }));
      return "decided";
    } finally {
      setDeciding(null);
    }
  }
  async function editApproval(record: PendingApprovalRecord, changes: Record<string, unknown>) {
    if (!api) throw new Error("Conecta tu Mac para cambiarlo.");
    const edited = await api.editApproval(record, changes);
    revision.current++;
    setData((d) => ({ ...d, approvals: d.approvals.map((item) => item.id === record.id ? edited : item) }));
    return edited;
  }
  async function attachment(id: string) {
    if (api) return api.attachment(id);
    const file = localFiles.current.get(id);
    if (!file) throw new Error("Ese archivo ya no está en la muestra.");
    return file;
  }
  const autoCharacter = useResolvedCharacter("azusa-auto");
  function videoCharacter(id: string) {
    const selection = data.selections.get(id) ?? defaultCharacterSelection(id);
    return selection === "azusa-auto" ? autoCharacter : selection;
  }
  function portraitFor(id: string) {
    return data.portraits.has(id) ? videoCharacter(id) : undefined;
  }
  function chooseCharacter(id: string, selection: CharacterSelection) {
    setData((d) => ({ ...d, selections: new Map(d.selections).set(id, selection) }));
    try {
      saveVideoCharacterSelection(localStorage, id, selection);
    } catch {
      setError("El personaje cambia solo por ahora. Este aparato no deja guardarlo.");
    }
  }
  function chooseAvatar(profile: BotProfile, variant: AvatarStyle, portrait: boolean) {
    setData((d) => {
      const portraits = new Set(d.portraits);
      if (portrait) portraits.add(profile.id);
      else portraits.delete(profile.id);
      return { ...d, portraits, variants: new Map(d.variants).set(profile.id, variant) };
    });
    try {
      saveAvatar(localStorage, profile.id, { variant, portrait, appearance: profile.appearance });
    } catch {
      setError("El avatar cambia solo por ahora. Este aparato no deja guardarlo.");
    }
  }
  function setPalette(botId: string, character: Character, appearance: RalseiAppearanceConfig) {
    setData((d) => {
      const next = new Map(d.palettes);
      next.set(botId, { ...next.get(botId), [character]: appearance });
      return { ...d, palettes: next };
    });
    try {
      savePalette(localStorage, botId, character, appearance);
    } catch {
      setError("Los colores cambian solo por ahora. Este aparato no deja guardarlos.");
    }
  }
  function markAppearance(profile: BotProfile, variant?: AvatarStyle): RalseiAppearanceConfig {
    const style = variant ?? data.variants.get(profile.id) ?? "ralsei";
    if (isCharacter(style)) return data.palettes.get(profile.id)?.[style] ?? presets[style];
    return profile.appearance;
  }
  function saveBot(next: BotProfile, creating: boolean, variant: AvatarStyle, portrait: boolean) {
    return run(async () => {
      const saved = !api
        ? creating
          ? next
          : { ...next, proactivity: bots.find((b) => b.id === next.id)?.proactivity ?? next.proactivity }
        : creating
          ? await api.createBot(next)
          : await api.patchBot(next.id, {
              provider: next.provider,
              modelHint: next.modelHint ?? null,
              roleTitle: next.roleTitle,
              appearance: next.appearance,
              compaction: { autoCompactAtTokens: next.compaction.autoCompactAtTokens }
            });
      setData((d) => ({
        ...d,
        bots: creating ? [...d.bots, saved] : d.bots.map((b) => (b.id === saved.id ? saved : b))
      }));
      chooseAvatar(saved, variant, portrait);
      if (creating) show(null, saved.id);
    });
  }
  async function saveRoute(
    id: string,
    patch: Pick<BotPatch, "provider" | "providerEndpointId" | "modelHint" | "fallbackChain">
  ) {
    if (!api) throw new Error("Conecta tu Mac para guardarlo.");
    const saved = await api.patchBot(id, patch);
    setData((d) => (d.api === api ? { ...d, bots: d.bots.map((b) => (b.id === saved.id ? saved : b)) } : d));
  }
  function switchProvider(provider: SubscriptionProvider) {
    return run(async () => {
      if (!api) return;
      const saved = await api.patchBot(selected, { provider, modelHint: null });
      setData((d) => ({ ...d, bots: d.bots.map((b) => (b.id === saved.id ? saved : b)) }));
    });
  }
  function recordActivity(state: ProactivityState) {
    setData((d) => ({
      ...d,
      activity: new Map(d.activity).set(state.botId, state),
      bots: d.bots.map((b) =>
        b.id === state.botId
          ? {
              ...b,
              proactivity: { ...b.proactivity, enabled: state.enabled, rejectedAtIso: state.rejectedAtIso }
            }
          : b
      )
    }));
  }
  function snippet(b: BotProfile) {
    const item = latest(sessions, b.id);
    if (item && item.id === session?.id) {
      const message = current && lastSaid(current.messages);
      return (message && messageSnippet(message)) || roleName(b.roleTitle);
    }
    return (item && snippets.get(item.id)) || roleName(b.roleTitle);
  }
  return {
    ...data,
    controls: api ?? demo,
    bot,
    session,
    mood,
    provider,
    pending,
    connecting,
    connectionError,
    error,
    setError,
    busy: busy || connecting || (talking !== null && talking === session?.id),
    deciding,
    decidingId,
    select,
    context,
    createGroup,
    ensureSession: async () => session ?? (await create()).session,
    recordActivity,
    send,
    callTurn,
    stop: turn ? () => turn.abort() : null,
    decide,
    editApproval,
    attachment,
    refreshToday,
    setNotify,
    refreshFiles,
    downloadFile,
    deleteFile,
    saveBot,
    chooseAvatar,
    videoCharacter,
    portraitFor,
    chooseCharacter,
    setPalette,
    markAppearance,
    saveRoute,
    effort,
    setEffort,
    switchProvider,
    snippets,
    snippet
  };
}

export type Workspace = ReturnType<typeof useWorkspace>;
