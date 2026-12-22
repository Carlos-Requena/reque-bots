import type { CharacterSelection } from "./characterSchedule.js";
import {
  AVATAR_EMOTIONS, VIDEO_CHARACTER_IDS, VIDEO_CHARACTERS, type VideoCharacterId
} from "./manifest.js";
import { say } from "../labels.js";
import type { AvatarSignal } from "./stateMachine.js";
import type { AvatarPlaybackInfo, VideoAvatarProps } from "./VideoAvatar.js";

type DebugState = AvatarSignal & Required<Pick<VideoAvatarProps, "variant" | "containerStyle" | "hairClipSide">>;
export const DEFAULT_DEBUG: DebugState = {
  emotion: "neutral", isThinking: false, isSpeaking: false, isSpeechPaused: false,
  isAwaitingConfirmation: false, variant: "dock", containerStyle: "framed", hairClipSide: "none"
};
const switches = [
  ["isThinking", "Pensando"], ["isSpeaking", "Hablando"],
  ["isSpeechPaused", "Pausa al hablar"], ["isAwaitingConfirmation", "Ofreciendo"]
] as const;

interface CharacterChoice {
  character: CharacterSelection;
  onCharacterChange: (id: CharacterSelection) => void;
}

function Portrait({ ids }: { ids: readonly VideoCharacterId[] }) {
  return <span className="character-face" data-pair={ids.length > 1}>
    {ids.map((id) => <img key={id} src={VIDEO_CHARACTERS[id].basePath + "face.jpg"} alt="" decoding="async" />)}
  </span>;
}

export function CharacterPicker({ character, onCharacterChange }: CharacterChoice) {
  const choices: readonly (readonly [CharacterSelection, string, readonly VideoCharacterId[]])[] = [
    ["azusa-auto", "Azusa, día y noche", ["azusa", "azusa-sleepy"]],
    ...VIDEO_CHARACTER_IDS.map((id) => [id, VIDEO_CHARACTERS[id].name, [id]] as const)
  ];
  return (
    <div className="character-picker" role="group" aria-label="Personaje">
      {choices.map(([id, name, ids]) => (
        <button type="button" key={id} aria-pressed={character === id} onClick={() => onCharacterChange(id)}>
          <Portrait ids={ids} /><span>{name}</span>
        </button>
      ))}
    </div>
  );
}

export function AvatarDebugPanel({ value, onChange, info, ...choice }: CharacterChoice & {
  value: DebugState;
  onChange: (state: DebugState) => void;
  info?: AvatarPlaybackInfo | undefined;
}) {
  return (
    <section className="avatar-debug" aria-label="Probar los clips">
      <CharacterPicker {...choice} />
      <div className="avatar-stats">
        <b>{info ? `${info.layer} · ${info.clip}` : "Cargando"}</b>
        {info && <>
          <span>{info.mode} · Grupo {info.poolCount} · {info.playbackRate.toFixed(2)}×</span>
          <span>Dibujo encima {info.overlay ?? "ninguno"}</span>
          <span>Descanso {info.cooldown === "off" ? "sin contar" : info.cooldown === "running" ? "contando" : "hecho"}</span>
        </>}
      </div>
      <div className="avatar-switches">
        {switches.map(([key, label]) => (
          <label key={key}>
            <input type="checkbox" checked={value[key]}
              onChange={(event) => onChange({ ...value, [key]: event.target.checked })} />
            {label}
          </label>
        ))}
      </div>
      <div className="avatar-switches">
        <label>Ver
          <select value={value.variant} onChange={({ target }) =>
            onChange({ ...value, variant: target.value === "call" ? "call" : "dock" })}>
            <option value="dock">Chat</option><option value="call">Llamada</option>
          </select>
        </label>
        <label>Marco
          <select value={value.containerStyle} onChange={({ target }) =>
            onChange({ ...value, containerStyle: target.value === "floating" ? "floating" : "framed" })}>
            <option value="framed">Con marco</option><option value="floating">Sin marco</option>
          </select>
        </label>
      </div>
      {value.containerStyle === "floating" && (
        <label>Difuminar el pelo
          <select value={value.hairClipSide} onChange={({ target }) => {
            const side = target.value;
            if (side === "left" || side === "right" || side === "both" || side === "none")
              onChange({ ...value, hairClipSide: side });
          }}>
            <option value="none">Ninguna</option><option value="left">Izquierda</option>
            <option value="right">Derecha</option><option value="both">Los dos</option>
          </select>
        </label>
      )}
      <div className="avatar-emotions" role="group" aria-label="Emoción">
        {AVATAR_EMOTIONS.map((emotion) => (
          <button key={emotion} type="button" aria-pressed={value.emotion === emotion}
            onClick={() => onChange({ ...value, emotion })}>{say(emotion)}</button>
        ))}
      </div>
      <button type="button" className="pill" onClick={() => onChange(DEFAULT_DEBUG)}>Empezar de cero</button>
    </section>
  );
}
