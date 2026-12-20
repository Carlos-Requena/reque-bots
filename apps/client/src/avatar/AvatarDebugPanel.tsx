import type { CharacterSelection } from "./characterSchedule.js";
import {
  AVATAR_EMOTIONS, VIDEO_CHARACTER_IDS, VIDEO_CHARACTERS, isVideoCharacterId
} from "./manifest.js";
import type { AvatarSignal } from "./stateMachine.js";
import type { AvatarPlaybackInfo, VideoAvatarProps } from "./VideoAvatar.js";

type DebugState = AvatarSignal & Required<Pick<VideoAvatarProps, "variant" | "containerStyle" | "hairClipSide">>;
export const DEFAULT_DEBUG: DebugState = {
  emotion: "neutral", isThinking: false, isSpeaking: false, isSpeechPaused: false,
  isAwaitingConfirmation: false, variant: "dock", containerStyle: "framed", hairClipSide: "none"
};
const switches = [
  ["isThinking", "Thinking"], ["isSpeaking", "Speaking"],
  ["isSpeechPaused", "Speech paused"], ["isAwaitingConfirmation", "Offering"]
] as const;

interface CharacterChoice {
  character: CharacterSelection;
  onCharacterChange: (id: CharacterSelection) => void;
}

export function CharacterPicker({ character, onCharacterChange }: CharacterChoice) {
  return (
    <label>
      Character
      <select value={character} onChange={({ target }) => {
        if (target.value === "azusa-auto" || isVideoCharacterId(target.value)) onCharacterChange(target.value);
      }}>
        <option value="azusa-auto">Azusa (Day / Night)</option>
        {VIDEO_CHARACTER_IDS.map((id) => <option key={id} value={id}>{VIDEO_CHARACTERS[id].name}</option>)}
      </select>
    </label>
  );
}

export function AvatarDebugPanel({ value, onChange, info, ...choice }: CharacterChoice & {
  value: DebugState;
  onChange: (state: DebugState) => void;
  info?: AvatarPlaybackInfo | undefined;
}) {
  return (
    <section className="avatar-debug" aria-label="Avatar Debug">
      <CharacterPicker {...choice} />
      <div className="avatar-stats">
        <b>{info ? `${info.layer} · ${info.clip}` : "Loading…"}</b>
        {info && <>
          <span>{info.mode} · Pool {info.poolCount} · {info.playbackRate.toFixed(2)}×</span>
          <span>Overlay {info.overlay ?? "off"}</span>
          <span>Cooldown {info.cooldown}</span>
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
        <label>Preview
          <select value={value.variant} onChange={({ target }) =>
            onChange({ ...value, variant: target.value === "call" ? "call" : "dock" })}>
            <option value="dock">Dock</option><option value="call">Call</option>
          </select>
        </label>
        <label>Style
          <select value={value.containerStyle} onChange={({ target }) =>
            onChange({ ...value, containerStyle: target.value === "floating" ? "floating" : "framed" })}>
            <option value="framed">Framed</option><option value="floating">Floating</option>
          </select>
        </label>
      </div>
      {value.containerStyle === "floating" && (
        <label>Hair edge fade
          <select value={value.hairClipSide} onChange={({ target }) => {
            const side = target.value;
            if (side === "left" || side === "right" || side === "both" || side === "none")
              onChange({ ...value, hairClipSide: side });
          }}>
            <option value="none">None</option><option value="left">Left</option>
            <option value="right">Right</option><option value="both">Both</option>
          </select>
        </label>
      )}
      <div className="avatar-emotions" role="group" aria-label="Emotion">
        {AVATAR_EMOTIONS.map((emotion) => (
          <button key={emotion} type="button" aria-pressed={value.emotion === emotion}
            onClick={() => onChange({ ...value, emotion })}>{emotion}</button>
        ))}
      </div>
      <button type="button" className="pill" onClick={() => onChange(DEFAULT_DEBUG)}>Reset preview</button>
    </section>
  );
}
