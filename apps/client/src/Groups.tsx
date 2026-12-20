import { useState } from "react";
import { MAX_GROUP_CHAT_BOTS, MIN_GROUP_CHAT_BOTS } from "@requena-bots/shared";
import { BotMark } from "./Avatar.js";
import type { Workspace } from "./useWorkspace.js";

export function Faces({ workspace: w, ids }: { workspace: Workspace; ids: string[] }) {
  return (
    <span className="faces">
      {ids.map((id) => {
        const bot = w.bots.find((b) => b.id === id);
        return (
          bot && (
            <BotMark
              key={id}
              botId={id}
              character={w.portraitFor(id)} variant={w.variants.get(id)}
              appearance={w.markAppearance(bot)}
              mood={w.session?.isGroupChat && id === w.selected ? w.mood : "idle"}
            />
          )
        );
      })}
    </span>
  );
}

export function NewGroup({ workspace: w, done }: { workspace: Workspace; done: () => void }) {
  const [ids, set] = useState([w.selected]);
  return (
    <form
      className="stack"
      onSubmit={async (e) => {
        e.preventDefault();
        const title = String(new FormData(e.currentTarget).get("title") ?? "");
        if (await w.createGroup(ids, title)) done();
      }}
    >
      <div className="row">
        <Faces workspace={w} ids={ids} />
        <small>
          {ids.length} of {MAX_GROUP_CHAT_BOTS} bots
        </small>
      </div>
      <label>
        Group name
        <input name="title" placeholder="Optional" maxLength={200} />
      </label>
      <div className="group-picker">
        {w.bots.map((bot) => (
          <label key={bot.id}>
            <BotMark botId={bot.id} character={w.portraitFor(bot.id)} variant={w.variants.get(bot.id)} appearance={w.markAppearance(bot)} />
            <span>{bot.name}</span>
            <input
              type="checkbox"
              checked={ids.includes(bot.id)}
              disabled={!ids.includes(bot.id) && ids.length >= MAX_GROUP_CHAT_BOTS}
              onChange={(e) => set(e.target.checked ? [...ids, bot.id] : ids.filter((id) => id !== bot.id))}
            />
          </label>
        ))}
      </div>
      <button className="primary" disabled={w.busy || ids.length < MIN_GROUP_CHAT_BOTS}>
        Create group
      </button>
    </form>
  );
}
