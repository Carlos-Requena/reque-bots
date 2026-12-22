import { useEffect, useMemo, useRef, useState } from "react";
import { Download, TriangleAlert } from "lucide-react";
import type { PendingApprovalRecord } from "@requena-bots/shared";
import { composioApproval, directApproval, visibleText } from "./ApprovalPreview.js";
import { reasonText } from "./labels.js";
import { hostOf, linkApproval } from "./DailyCards.js";
import { CHANGES, routineApproval, routineChange } from "./RoutineCard.js";
import type { Place } from "./Home.js";
import { Doll, dollOf, roleOf } from "./look/cast.js";
import type { Notice } from "./look/Island.js";
import { tokenPrompt } from "./daemonClient.js";
import { useUpdateOffer } from "./UpdatesCard.js";
import { messageSnippet, type Workspace } from "./useWorkspace.js";

const LIFE = 6500;

export function wishTitle(record: PendingApprovalRecord) {
  const preview = composioApproval(record);
  if (preview) return "Usar " + preview.summary;
  const routine = routineApproval(record);
  if (routine) return "Rutina nueva: " + visibleText(routine.name);
  const change = routineChange(record);
  const link = linkApproval(record);
  if (link) return link.title + ": " + visibleText(hostOf(link.url));
  if (change) return CHANGES[change.change].ask + ": " + visibleText(change.name);
  const direct = directApproval(record);
  if (direct) return visibleText(direct.label + ": " + direct.title);
  return visibleText(reasonText(record.reason) || record.actionKey);
}

type Arrival = { id: string; botId: string; title: string; body: string; place?: Place; review?: boolean };

/** What the island says: errors at once, and what the bots did while the owner was looking elsewhere. */
export function useNotices({ w, tea, watching, covered, review, enter, settings, updates }: {
  w: Workspace; tea: boolean; watching: boolean; covered: boolean;
  review: () => void; enter: (place: Place) => void; settings: () => void; updates: () => void;
}): readonly Notice[] {
  const [arrivals, setArrivals] = useState<readonly Arrival[]>([]);
  const offer = useUpdateOffer();
  const known = useRef<Set<string>>(undefined);
  const spoke = useRef<string | undefined>(undefined);
  const nameOf = (id: string) => w.bots.find((bot) => bot.id === id)?.name ?? id;
  const push = (arrival: Arrival) => setArrivals((old) => [...old.filter((item) => item.id !== arrival.id), arrival].slice(-4));

  useEffect(() => {
    const ids = w.approvals.map((item) => item.id);
    const before = known.current;
    known.current = w.connecting ? undefined : new Set(ids);
    setArrivals((old) => old.some((item) => item.review && !ids.includes(item.id))
      ? old.filter((item) => !item.review || ids.includes(item.id)) : old);
    if (!before || !known.current) return;
    for (const record of w.approvals) {
      if (before.has(record.id) || (watching && record.sessionId === w.session?.id)) continue;
      push({ id: record.id, botId: record.botId, title: nameOf(record.botId) + " pide permiso", body: wishTitle(record), review: true });
    }
  }, [w.approvals, w.connecting]);

  const last = w.current?.messages.at(-1);
  const answered = last?.role === "assistant" && w.current?.mood === "happy" ? last : undefined;
  useEffect(() => {
    if (!answered || spoke.current === answered.id) return;
    spoke.current = answered.id;
    if (watching) return;
    const botId = answered.authorBotId ?? w.selected;
    push({
      id: answered.id, botId, title: nameOf(botId), body: messageSnippet(answered),
      place: { botId: w.selected, ...(w.session?.isGroupChat && { room: w.session }) }
    });
  }, [answered?.id, watching]);
  useEffect(() => {
    if (watching) setArrivals((old) => old.filter((item) => !item.place));
  }, [watching]);

  return useMemo(() => {
    const notices: Notice[] = [];
    if (w.error && !covered) notices.push({
      id: "error:" + w.error, tone: "alert", title: w.error === tokenPrompt ? "Falta la clave de tu Mac" : w.error,
      art: <span className="island-art"><TriangleAlert /></span>, close: () => w.setError((shown) => shown === w.error ? "" : shown),
      ...(w.error === tokenPrompt && { action: { label: "Conectar", run: settings } })
    });
    if (tea) return notices;
    for (const { id, botId, title, body, place } of arrivals) {
      const wish = w.approvals.find((record) => place ? record.botId === botId : record.id === id);
      if (wish && (place || (watching && wish.sessionId === w.session?.id))) continue;
      const bot = w.bots.find((item) => item.id === botId);
      const close = () => setArrivals((old) => old.filter((item) => item.id !== id));
      notices.push({
        id, tone: "info", title, body, close, life: LIFE,
        art: <Doll id={dollOf(w, botId)} tint={bot && roleOf(bot).glow} mood="happy" size={38} />,
        action: { label: place ? "Abrir" : "Ver", run: () => { close(); if (place) enter(place); else review(); } }
      });
    }
    if (offer) notices.push({
      id: "update:" + offer.version, tone: "info", title: "Hay versión nueva", body: "Es la " + offer.version + ".",
      art: <span className="island-art"><Download /></span>, close: offer.dismiss, action: { label: "Ver", run: updates }
    });
    return notices;
  }, [w.error, covered, tea, arrivals, offer?.version, w.bots, w.approvals, watching, w.session?.id]);
}

