import { useState } from "react";
import { MAX_GROUP_CHAT_BOTS, MIN_GROUP_CHAT_BOTS } from "@requena-bots/shared";
import { Face, Faces } from "./look/Face.js";
import type { Workspace } from "./useWorkspace.js";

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
        <Faces w={w} ids={ids} />
        <small>
          {ids.length} de {MAX_GROUP_CHAT_BOTS} bots
        </small>
      </div>
      <label>
        Nombre de la sala
        <input name="title" placeholder="Opcional" maxLength={200} />
      </label>
      <div className="group-picker">
        {w.bots.map((bot) => (
          <label key={bot.id}>
            <Face w={w} bot={bot} size={52} still={!ids.includes(bot.id)} />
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
        Crear la sala
      </button>
    </form>
  );
}
