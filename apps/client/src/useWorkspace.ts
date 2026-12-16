import { useEffect, useRef, useState } from "react";
import {
  type ApprovalUserAction,
  type BotProfile,
  type BotVisualMood,
  type PendingApprovalRecord,
  type ProviderHealthStatus,
  type SessionRecord,
  type SubscriptionProvider
} from "@requena-bots/shared";
import { canDecide, daemonClient, type Connection, type Daemon } from "./daemonClient.js";
import {
  applyEvent,
  conversation,
  localMessage,
  localSession,
  sampleConversation,
  type Conversation
} from "./conversation.js";
import { readAvatar, saveAvatar, type AvatarStyle } from "./preferences.js";
import { fleet, research, updateTokens } from "./preview.js";

export const providers = { codex: "Codex", claude: "Claude", antigravity: "Antigravity" };

export function describe(error: unknown) {
  if (error instanceof TypeError || error instanceof DOMException)
    return "Cannot reach the daemon. Check the URL and retry in Settings.";
  if (error instanceof Error && error.name === "ZodError")
    return "Invalid data. Check the fields and daemon version.";
  return error instanceof Error ? error.message : "Something went wrong. Please retry.";
}

function latest(sessions: SessionRecord[], botId: string) {
  return sessions.find((item) => !item.isGroupChat && item.botIds.includes(botId));
}

interface WorkspaceData {
  api: Daemon | null;
  bots: BotProfile[];
  variants: Map<string, AvatarStyle>;
  sessions: SessionRecord[];
  providers: ProviderHealthStatus[];
  approvals: PendingApprovalRecord[];
  selected: string;
  current: Conversation | null;
}

function avatarPreferences(profiles: BotProfile[], local: boolean) {
  const variants = new Map<string, AvatarStyle>();
  const bots = profiles.map((bot) => {
    const { variant, appearance } = readAvatar(localStorage, bot.id);
    variants.set(bot.id, variant);
    return local && appearance ? { ...bot, appearance } : bot;
  });
  return { variants, bots };
}

function preview(): WorkspaceData {
  const { thread, approval } = sampleConversation();
  return {
    api: null,
    ...avatarPreferences(fleet, true),
    sessions: [thread.session],
    providers: [],
    approvals: [approval],
    selected: research.id,
    current: thread
  };
}

async function live(api: Daemon, previous: string): Promise<WorkspaceData> {
  const providers = await api.health();
  const [bots, sessions, approvals] = await Promise.all([api.bots(), api.sessions(), api.approvals()]);
  const selected = bots.find((b) => b.id === previous)?.id ?? bots[0]?.id;
  if (!selected) throw new Error("No bots registered on this daemon.");
  const session = latest(sessions, selected);
  const detail = session && (await api.session(session.id));
  return {
    api,
    providers,
    ...avatarPreferences(bots, false),
    sessions,
    approvals,
    selected,
    current: detail ? conversation(detail.session, detail.messages) : null
  };
}

function replaceSession(sessions: SessionRecord[], session: SessionRecord) {
  return [session, ...sessions.filter((s) => s.id !== session.id)];
}

export function useWorkspace(connection: Connection, inspectingApprovals: boolean) {
  const [data, setData] = useState(preview);
  const [connecting, setConnecting] = useState(true);
  const [connectionError, setConnectionError] = useState("");
  const [busy, setBusy] = useState(false);
  const [turn, setTurn] = useState<AbortController | null>(null);
  const [error, setError] = useState("");
  const [snippets, setSnippets] = useState(new Map<string, string>());
  const [deciding, setDeciding] = useState(false);
  const cache = useRef(new Map<string, Conversation>());
  const revision = useRef(0);
  const { api, current, sessions, bots, selected, approvals } = data;
  const bot = bots.find((b) => b.id === selected) ?? research;
  const session = current?.session;
  const pending = approvals.filter((item) => item.sessionId === session?.id);
  const mood: BotVisualMood = pending.some((item) => item.botId === selected)
    ? "waiting_approval"
    : (current?.mood ?? "idle");
  const provider = data.providers.find((p) => p.provider === bot.provider);

  useEffect(() => {
    const controller = new AbortController();
    const client = daemonClient(connection, controller.signal);
    setConnecting(true);
    setError("");
    setConnectionError("");
    void live(client, selected)
      .then((result) => {
        if (controller.signal.aborted) return;
        cache.current.clear();
        setSnippets(new Map());
        setData(result);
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

  useEffect(() => {
    if (!api || connecting) return;
    let active = true;
    async function refresh(client: Daemon) {
      const version = ++revision.current;
      try {
        const approvals = await client.approvals();
        if (active && revision.current === version) {
          setData((d) => ({ ...d, approvals }));
          setConnectionError("");
        }
      } catch (failure) {
        if (active && revision.current === version) setConnectionError(describe(failure));
      }
    }
    const poll = () => {
      if (!document.hidden) void refresh(api);
    };
    if (inspectingApprovals) poll();
    const timer = window.setInterval(poll, 15000);
    window.addEventListener("focus", poll);
    return () => {
      active = false;
      clearInterval(timer);
      window.removeEventListener("focus", poll);
    };
  }, [api, connecting, inspectingApprovals]);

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
        const text = detail?.messages.at(-1)?.content;
        if (active && text) setSnippets((old) => new Map(old).set(item.id, text.slice(0, 200)));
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
      show(
        detail ? conversation(detail.session, detail.messages) : (cache.current.get(target.id) ?? null),
        id
      );
    });
  }
  async function create(signal?: AbortSignal) {
    const next = api ? await api.createSession([selected], signal) : localSession(selected, bot.name);
    const thread = conversation(next);
    show(thread);
    return thread;
  }
  function context(action: "compact" | "reset" | "new") {
    return run(async () => {
      if (action === "new") {
        await create();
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
          ? "Context reset · Transcript and memories kept"
          : result.compacted
            ? "Context compacted"
            : "No messages to compact"
      });
    });
  }
  function send(text: string, accepted: () => void, restore: (sessionId: string) => void) {
    return run(async () => {
      if (!api) {
        const thread = current ?? (await create());
        const sessionId = thread.session.id;
        const ask = localMessage(sessionId, text);
        const reply = localMessage(
          sessionId,
          "I can help with " +
            bot.roleTitle.toLowerCase() +
            ". Connect a daemon in Settings for a live response.",
          bot.id
        );
        accepted();
        show({
          ...thread,
          messages: [...thread.messages, ask, reply],
          mood: "happy",
          session: {
            ...thread.session,
            activeTokens: updateTokens(
              thread.session.activeTokens,
              ask.estimatedTokens + reply.estimatedTokens
            )
          }
        });
        setSnippets((old) => new Map(old).set(sessionId, reply.content));
        return;
      }
      const controller = new AbortController();
      setTurn(controller);
      let started = false;
      let compacted = false;
      let sessionId = session?.id;
      try {
        sessionId ??= (await create(controller.signal)).session.id;
        await api.send(
          sessionId,
          selected,
          text,
          (event) => {
            if (event.type === "turn_started") {
              started = true;
              accepted();
            }
            if (event.type === "approval_required") revision.current++;
            if (event.type === "compaction_triggered") compacted = true;
            if (event.type === "turn_completed")
              setSnippets((old) => new Map(old).set(event.sessionId, event.message.content.slice(0, 200)));
            setData((d) => {
              if (!d.current || d.current.session.id !== sessionId) return d;
              const current = applyEvent(d.current, event);
              return {
                ...d,
                current,
                approvals:
                  event.type === "approval_required"
                    ? [event.approval, ...d.approvals.filter((a) => a.id !== event.approval.id)]
                    : d.approvals,
                sessions:
                  event.type === "turn_completed" ? replaceSession(d.sessions, current.session) : d.sessions
              };
            });
          },
          controller.signal
        );
        if (compacted) {
          const detail = await api.session(sessionId, controller.signal);
          setData((d) =>
            d.current?.session.id === detail.session.id
              ? {
                  ...d,
                  current: { ...d.current, session: detail.session, messages: detail.messages },
                  sessions: replaceSession(d.sessions, detail.session)
                }
              : d
          );
        }
      } catch (failure) {
        const stopped = controller.signal.aborted;
        if (!sessionId) {
          if (!stopped) throw failure;
          return;
        }
        if (!started) restore(sessionId);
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
                  notice: stopped ? "Stream stopped" : d.current.notice
                }
              }
        );
        if (!stopped && failure instanceof TypeError) setConnectionError(describe(failure));
      } finally {
        setTurn(null);
      }
    });
  }
  async function decide(record: PendingApprovalRecord, action: ApprovalUserAction) {
    if (deciding || connecting || !canDecide(record, action)) return;
    setDeciding(true);
    setError("");
    try {
      if (api) await api.decide(record, action);
      revision.current++;
      setData((d) => ({
        ...d,
        approvals: d.approvals.filter((a) => a.id !== record.id),
        current:
          d.current && d.current.session.id === record.sessionId
            ? {
                ...d.current,
                notice:
                  action === "deny"
                    ? "Request denied"
                    : action === "allow_once"
                      ? "Allowed once"
                      : "Always allowed",
                mood: d.current.mood === "waiting_approval" ? (busy ? "working" : "idle") : d.current.mood
              }
            : d.current
      }));
    } catch (failure) {
      setError(describe(failure));
    } finally {
      setDeciding(false);
    }
  }
  function chooseAvatar(profile: BotProfile, variant: AvatarStyle) {
    setData((d) => ({ ...d, variants: new Map(d.variants).set(profile.id, variant) }));
    try {
      saveAvatar(localStorage, profile.id, { variant, appearance: profile.appearance });
    } catch {
      setError("Avatar changed for this session. Device storage is unavailable.");
    }
  }
  function saveBot(next: BotProfile, creating: boolean, variant: AvatarStyle) {
    return run(async () => {
      const saved = !api
        ? next
        : creating
          ? await api.createBot(next)
          : await api.patchBot(next.id, {
              provider: next.provider,
              modelHint: next.modelHint ?? null,
              roleTitle: next.roleTitle,
              appearance: next.appearance,
              proactivity: { enabled: next.proactivity.enabled },
              compaction: { autoCompactAtTokens: next.compaction.autoCompactAtTokens }
            });
      setData((d) => ({
        ...d,
        bots: creating ? [...d.bots, saved] : d.bots.map((b) => (b.id === saved.id ? saved : b))
      }));
      chooseAvatar(saved, variant);
      if (creating) show(null, saved.id);
    });
  }
  function switchProvider(provider: SubscriptionProvider) {
    return run(async () => {
      if (!api) return;
      const saved = await api.patchBot(selected, { provider, modelHint: null });
      setData((d) => ({ ...d, bots: d.bots.map((b) => (b.id === saved.id ? saved : b)) }));
    });
  }
  function snippet(b: BotProfile) {
    const item = latest(sessions, b.id);
    if (item && item.id === session?.id)
      return current?.messages.at(-1)?.content.slice(0, 200) ?? b.roleTitle;
    return (item && snippets.get(item.id)) || b.roleTitle;
  }
  return {
    ...data,
    bot,
    session,
    mood,
    provider,
    pending,
    connecting,
    connectionError,
    error,
    setError,
    busy: busy || connecting,
    deciding,
    select,
    context,
    send,
    stop: turn ? () => turn.abort() : null,
    decide,
    saveBot,
    chooseAvatar,
    switchProvider,
    snippet
  };
}

export type Workspace = ReturnType<typeof useWorkspace>;
