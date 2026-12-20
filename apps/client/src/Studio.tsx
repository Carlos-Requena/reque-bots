import { useEffect, useState } from "react";
import { RotateCcw } from "lucide-react";
import {
  BotProfileSchema,
  BotVisualMoodSchema,
  CONTEXT_COMPACTION_MAX_TOKENS,
  CONTEXT_COMPACTION_MIN_TOKENS,
  DEFAULT_SPECIALIST_FLEET,
  SubscriptionProviderSchema,
  type BotVisualMood,
  type RalseiAppearanceConfig
} from "@requena-bots/shared";
import { BotMark } from "./Avatar.js";
import {
  avatarStyles, controls, isCharacter, modelForStyle, presets,
  type AvatarStyle, type Model
} from "./preferences.js";
import { AvatarDebugPanel, CharacterPicker, DEFAULT_DEBUG } from "./avatar/AvatarDebugPanel.js";
import { VideoAvatar, type AvatarPlaybackInfo } from "./avatar/VideoAvatar.js";
import { defaultCharacterSelection, useResolvedCharacter, type CharacterSelection } from "./avatar/characterSchedule.js";
import { colors, moods } from "./preview.js";
import { providers, type Workspace } from "./useWorkspace.js";

function draftBot() {
  const id = crypto.randomUUID();
  return BotProfileSchema.parse({
    id,
    name: "New Bot",
    roleTitle: "Personal assistant",
    provider: "codex",
    securityZoneId: "Bot-" + id
  });
}

export function Studio({
  workspace: w,
  creating,
  paused,
  done
}: {
  workspace: Workspace;
  creating: boolean;
  paused: boolean;
  done?: () => void;
}) {
  const [original, setOriginal] = useState(() => (creating ? draftBot() : w.bot));
  const [bot, edit] = useState(original);
  const { provider, providerEndpointId, modelHint, fallbackChain } = w.bot;
  useEffect(() => {
    if (creating) return;
    const sync = (profile: typeof original) => ({
      ...profile,
      provider,
      providerEndpointId,
      modelHint,
      fallbackChain
    });
    setOriginal(sync);
    edit(sync);
  }, [creating, provider, providerEndpointId, modelHint, fallbackChain]);
  const [initialStyle, setInitialStyle] = useState<AvatarStyle>(
    () => w.variants.get(original.id) ?? "ralsei"
  );
  const [variant, setVariant] = useState(initialStyle);
  const [initialPortrait, setInitialPortrait] = useState(creating || w.portraits.has(original.id));
  const [portrait, setPortrait] = useState(initialPortrait);
  const [saved, setSaved] = useState(false);
  const [initialCharacter, setInitialCharacter] = useState(() => w.selections.get(original.id) ?? defaultCharacterSelection(original.id));
  const [character, setCharacter] = useState(initialCharacter);
  const resolved = useResolvedCharacter(character);
  const [debug, setDebug] = useState<typeof DEFAULT_DEBUG | null>(null);
  const [telemetry, setTelemetry] = useState<AvatarPlaybackInfo>();
  const canDebug = (import.meta as ImportMeta & { env: { DEV: boolean } }).env.DEV ||
    (typeof location !== "undefined" && new URLSearchParams(location.search).get("avatarDebug") === "1");
  const [drafts, setDrafts] = useState<Partial<Record<Model, RalseiAppearanceConfig>>>({});
  const model = modelForStyle(variant) ?? "ralsei-classic";
  const labels = controls[model];
  const appearance = drafts[model] ?? (model === "ralsei-classic" ? original.appearance : w.markAppearance(original, model));
  const ralseiAppearance = drafts["ralsei-classic"] ?? original.appearance;
  const restoreTarget = model === "ralsei-classic"
    ? (DEFAULT_SPECIALIST_FLEET.find((item) => item.id === original.id)?.appearance ?? presets[model])
    : presets[model];

  function selectCharacter(value: CharacterSelection) {
    setCharacter(value);
    if (!creating) w.chooseCharacter(original.id, value);
  }
  function choose(style: AvatarStyle, usePortrait = false) {
    setVariant(style);
    setPortrait(usePortrait);
    setSaved(false);
    if (!creating) w.chooseAvatar(original, style, usePortrait);
  }
  const [name, rename] = useState(creating ? "" : original.name);
  const [threshold, setThreshold] = useState(String(original.compaction.autoCompactAtTokens));
  const [demo, preview] = useState<BotVisualMood>("idle");

  function paint(patch: Partial<RalseiAppearanceConfig>) {
    setSaved(false);
    setDrafts({ ...drafts, [model]: { ...appearance, ...patch } });
  }
  const mood = creating || w.mood === "idle" ? demo : w.mood;
  return (
    <form
      className="studio stack"
      onChange={() => setSaved(false)}
      onSubmit={async (e) => {
        e.preventDefault();
        const next = {
          ...bot,
          appearance: ralseiAppearance,
          name: name.trim(),
          roleTitle: bot.roleTitle.trim(),
          compaction: { ...bot.compaction, autoCompactAtTokens: Number(threshold) }
        };
        if (await w.saveBot(next, creating, variant, portrait)) {
          setOriginal(next);
          setInitialStyle(variant);
          for (const [key, value] of Object.entries(drafts)) {
            if (isCharacter(key) && value) w.setPalette(next.id, key, value);
          }
          setInitialPortrait(portrait);
          w.chooseCharacter(next.id, character);
          setInitialCharacter(character);
          setSaved(true);
          done?.();
        }
      }}
    >
      <VideoAvatar
        character={resolved}
        paused={paused}
        {...(debug ?? {
          variant: "dock",
          emotion: mood === "happy" ? "happy" : mood === "error" ? "sad" : "neutral",
          isThinking: mood === "thinking" || mood === "working",
          isAwaitingConfirmation: w.pending.some((item) => item.botId === w.bot.id)
        })}
        onTelemetry={debug ? setTelemetry : undefined}
      />
      {creating ? (
        <input
          className="name"
          aria-label="Bot name"
          placeholder="Name your bot"
          required
          maxLength={64}
          value={name}
          onChange={(e) => rename(e.target.value)}
        />
      ) : (
        <h2>{bot.name}</h2>
      )}
      {canDebug && (
        <button type="button" className="pill" aria-expanded={!!debug} onClick={() => {
          setTelemetry(undefined);
          setDebug(debug ? null : DEFAULT_DEBUG);
        }}>Avatar Debug</button>
      )}
      {debug ? (
        <AvatarDebugPanel character={character} onCharacterChange={selectCharacter}
          value={debug} onChange={setDebug} info={telemetry} />
      ) : <CharacterPicker character={character} onCharacterChange={selectCharacter} />}
      <div className="avatar-picker">
        <div className="row">
          <h3>2D avatar</h3>
          <small>{portrait ? "Character portrait" : variant === "ralsei" ? "Ralsei-Bot" : variant.replace("-", " ")}</small>
        </div>
        <div className="avatar-grid" role="group" aria-label="2D avatar">
          <button type="button" title="Character portrait" aria-pressed={portrait}
            onClick={() => choose(variant, true)}>
            <BotMark appearance={appearance} character={resolved} mood={mood} />
          </button>
          {avatarStyles.map((style) => (
            <button
              type="button"
              key={style}
              title={style === "ralsei" ? "Ralsei-Bot" : style.replace("-", " ")}
              aria-pressed={!portrait && variant === style}
              onClick={() => choose(style)}
            >
              <BotMark
                appearance={
                  isCharacter(style) ? (drafts[style] ?? w.markAppearance(original, style)) : ralseiAppearance
                }
                botId={bot.id}
                variant={style}
                mood={style === variant ? mood : "idle"}
              />
            </button>
          ))}
        </div>
      </div>
      <details className="customize" open={creating || !!done}>
        <summary>Customize</summary>
        <div className="stack">
          <label>
            Role
            <input
              required
              maxLength={120}
              value={bot.roleTitle}
              onChange={(e) => edit({ ...bot, roleTitle: e.target.value })}
            />
          </label>
          {bot.providerEndpointId || bot.fallbackChain?.length ? (
            <small>Manage the primary provider and backups in Settings → Fallback.</small>
          ) : (
            <div role="group" aria-label="Provider" className="segment">
              {SubscriptionProviderSchema.options.map((provider) => (
                <button
                  type="button"
                  key={provider}
                  aria-pressed={provider === bot.provider}
                  onClick={() => {
                    setSaved(false);
                    edit({
                      ...bot,
                      provider,
                      modelHint: provider === original.provider ? original.modelHint : undefined
                    });
                  }}
                >
                  {providers[provider]}
                </button>
              ))}
            </div>
          )}
          <h3>SVG avatar colors</h3>
          {portrait && <small>Pick an SVG avatar to use these colors.</small>}
          <div className="row">
            <div className="segment" role="group" aria-label={labels.variant}>
              {(["light", "shadow"] as const).map((furVariant) => (
                <button
                  type="button"
                  key={furVariant}
                  aria-pressed={appearance.furVariant === furVariant}
                  onClick={() => paint({ furVariant })}
                >
                  {labels[furVariant]}
                </button>
              ))}
            </div>
            <label className="switch">
              {labels.accessory}
              <input
                type="checkbox"
                checked={appearance.wearingHat}
                onChange={(e) => paint({ wearingHat: e.target.checked })}
              />
            </label>
          </div>
          <div className="swatches">
            {(Object.keys(colors) as (keyof typeof colors)[]).map((key) => (
              <label key={key}>
                <span style={{ backgroundColor: appearance[key] }}>
                  <input
                    type="color"
                    value={appearance[key]}
                    onChange={(e) => paint({ [key]: e.target.value })}
                  />
                </span>
                {labels.colors[key]}
              </label>
            ))}
          </div>
          <button type="button" className="pill" onClick={() => paint(restoreTarget)}>
            Restore preset
          </button>
          <details>
            <summary>Model, context & activity</summary>
            <div className="stack">
              <label>
                Model hint
                <input
                  value={bot.modelHint ?? ""}
                  placeholder="Provider default"
                  maxLength={128}
                  pattern="[A-Za-z0-9][A-Za-z0-9._:\/@\[\]\-]*"
                  onChange={(e) => edit({ ...bot, modelHint: e.target.value || undefined })}
                />
              </label>
              <label>
                Auto-compact at (tokens)
                <input
                  type="number"
                  min={CONTEXT_COMPACTION_MIN_TOKENS}
                  max={CONTEXT_COMPACTION_MAX_TOKENS}
                  value={threshold}
                  required
                  onChange={(e) => setThreshold(e.target.value)}
                />
              </label>
              <small>
                Proactivity ·{" "}
                {creating
                  ? "Off"
                  : w.bot.proactivity.rejectedAtIso
                    ? "Rejected"
                    : w.bot.proactivity.enabled
                      ? "Read-only"
                      : "Off"}{" "}
                · Manage in Tools
              </small>
              <label>
                Preview mood
                <select
                  value={demo}
                  disabled={!creating && w.mood !== "idle"}
                  onChange={(e) => preview(BotVisualMoodSchema.parse(e.target.value))}
                >
                  {BotVisualMoodSchema.options.map((key) => (
                    <option key={key} value={key}>
                      {moods[key]}
                    </option>
                  ))}
                </select>
              </label>
              <small>Workspace · {bot.securityZoneId}</small>
            </div>
          </details>
          <div className="row actions">
            <button
              type="button"
              title="Restore original settings"
              className="icon"
              onClick={() => {
                edit(original);
                setDrafts({});
                choose(initialStyle, initialPortrait);
                selectCharacter(initialCharacter);
                setDebug(null);
                setSaved(false);
                setThreshold(String(original.compaction.autoCompactAtTokens));
                preview("idle");
              }}
            >
              <RotateCcw />
            </button>
            <button className="primary" disabled={w.busy || !name.trim() || !bot.roleTitle.trim()}>
              {creating ? "Create" : saved ? "Saved" : "Save changes"}
            </button>
          </div>
          {!w.api && (
            <small>
              Avatar and character settings stay on this device. Other preview changes last until you connect or
              reload.
            </small>
          )}
        </div>
      </details>
    </form>
  );
}
