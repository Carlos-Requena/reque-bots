import { useCallback, useEffect, useState, type CSSProperties } from "react";
import { ChevronRight } from "lucide-react";
import type { RoutineRecord, TodaySnapshot } from "@requena-bots/shared";
import type { Panel } from "./Menu.js";
import { Doll, dollOf, roleOf } from "./look/cast.js";
import { Switch } from "./look/controls.js";
import { findingTitle } from "./labels.js";
import { clock, clockLabel, isToday } from "./look/when.js";
import { describe, type Workspace } from "./useWorkspace.js";

export function everyLabel(routine: Pick<RoutineRecord, "triggers">): string {
  const [trigger] = routine.triggers;
  if (!trigger) return "Solo cuando tú quieras";
  if (trigger.kind === "webhook") return "Cuando llega un aviso";
  if (trigger.kind === "event") return trigger.source === "mail" ? "Cuando llega un correo" :
    trigger.source === "github" ? "Cuando hay novedades en GitHub" : "Cuando cambia una web";
  if (trigger.kind === "clock") return clockLabel(trigger) + (trigger.nextRunAtIso ? "" : ". Ya pasó");
  const next = new Date(trigger.nextRunAtIso);
  const { intervalMinutes: minutes } = trigger;
  if (minutes === 1440) return "Cada día a las " + clock(next);
  if (minutes === 10_080) return "Cada " + next.toLocaleDateString("es", { weekday: "long" }) + " a las " + clock(next);
  if (minutes % 1440 === 0) return "Cada " + minutes / 1440 + " días";
  if (minutes % 60 === 0) return minutes === 60 ? "Cada hora" : "Cada " + minutes / 60 + " horas";
  return "Cada " + minutes + " min";
}

export function useRoutines(w: Workspace) {
  const { controls, routineRevision } = w;
  const [routines, set] = useState<readonly RoutineRecord[]>();
  const [saving, save] = useState<string>();
  const load = useCallback(async () => {
    try {
      set(await controls.routines());
    } catch {
      set([]);
    }
  }, [controls]);
  useEffect(() => set(undefined), [controls]);
  useEffect(() => void load(), [load, routineRevision]);
  async function toggle(routine: RoutineRecord, enabled: boolean) {
    save(routine.id);
    set((old) => old?.map((item) => item.id === routine.id ? { ...item, enabled } : item));
    try {
      const saved = await controls.patchRoutine(routine.id, { enabled });
      set((old) => old?.map((item) => item.id === saved.id ? saved : item));
    } catch (error) {
      set((old) => old?.map((item) => item.id === routine.id ? routine : item));
      w.setError(describe(error));
    } finally {
      save(undefined);
    }
  }
  return { routines, saving, toggle };
}

interface Moment {
  id: string;
  at: Date;
  title: string;
  botId: string | undefined;
}

export function dayMoments(today: TodaySnapshot | undefined, routines: readonly RoutineRecord[], now: Date): readonly Moment[] {
  const past = (today?.recentNotifications ?? []).filter((item) => isToday(item.createdAtIso, now))
    .map((item) => ({ id: item.id, at: new Date(item.createdAtIso), title: findingTitle(item), botId: item.botId }));
  const next = routines.filter((routine) => routine.enabled).flatMap((routine) => routine.triggers.flatMap((trigger) =>
    trigger.enabled && trigger.kind !== "webhook" && trigger.nextRunAtIso && isToday(trigger.nextRunAtIso, now)
      ? [{ id: trigger.id, at: new Date(trigger.nextRunAtIso), title: routine.name, botId: routine.botId }] : []));
  return [...past, ...next].sort((a, b) => a.at.getTime() - b.at.getTime());
}

/** The day as one line: what already happened, where it is now and what comes next. */
export function DayLine({ w, moments, now }: { w: Workspace; moments: readonly Moment[]; now: Date }) {
  const nextIndex = moments.findIndex((moment) => moment.at > now);
  const done = nextIndex < 0 ? moments.length : nextIndex;
  if (!moments.length) return <small className="day-empty">Hoy no hay nada apuntado. Lo que hagan tus rutinas saldrá aquí.</small>;
  return (
    <ol className="day-line" style={{ "--done": moments.length > 1 ? Math.min(1, done / (moments.length - 1)) : done } as CSSProperties}>
      {moments.map((moment, index) => {
        const bot = w.bots.find((item) => item.id === moment.botId);
        return (
          <li key={moment.id} data-state={index < done ? "past" : index === done ? "next" : "later"}
            style={{ "--i": index, ...(bot && { "--tint": roleOf(bot).tint }) } as CSSProperties}>
            <time dateTime={moment.at.toISOString()}>{clock(moment.at)}</time><span>{moment.title}</span>
          </li>
        );
      })}
    </ol>
  );
}

export function RoutineList({ w, routines, saving, toggle, open }: ReturnType<typeof useRoutines> & {
  w: Workspace; open: (panel: Panel) => void;
}) {
  if (!routines) return <small role="status">Mirando las rutinas</small>;
  return (
    <div className="card-list">
      {routines.map((routine) => {
        const bot = w.bots.find((item) => item.id === routine.botId);
        return <Switch key={routine.id} label={routine.name} detail={everyLabel(routine)} checked={routine.enabled} disabled={saving === routine.id}
          icon={<Doll id={dollOf(w, routine.botId)} tint={bot && roleOf(bot).tint} mood={routine.enabled ? "idle" : "sleep"} size={34} />}
          change={(enabled) => void toggle(routine, enabled)} />;
      })}
      <button type="button" className="card-more" onClick={() => open("Automations")}>
        {routines.length ? "Cambiar o añadir" : "Crear la primera rutina"}<ChevronRight />
      </button>
    </div>
  );
}
