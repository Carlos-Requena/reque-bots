import { useEffect, useMemo, useRef, useState } from "react";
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
  avatarStyles,
  controls,
  isCharacter,
  isCompanionModel,
  isModel,
  modelForStyle,
  models,
  presets,
  readFace,
  readModel,
  saveFace,
  saveModel,
  savePalette,
  styleForModel,
  validateGlb,
  type AvatarStyle,
  type Model
} from "./preferences.js";
import { Stage } from "./Stage.js";
import { DEFAULT_FACE_TUNING, FACE_TUNING_LIMITS, type FaceTuning } from "./scene/companion/faceStyles.js";
import type { Speech, StageStatus } from "./scene/stage.js";

const faceControls: [keyof FaceTuning, string][] = [
  ["eyeScale", "Eye size"],
  ["eyeSpacing", "Eye distance"],
  ["eyeY", "Eye height"],
  ["browScale", "Brow size"],
  ["browY", "Brow height"],
  ["mouthScale", "Mouth size"],
  ["mouthY", "Mouth height"]
];

function storedFace(id: string, model: Model) {
  try {
    return readFace(localStorage, id, model);
  } catch {
    return DEFAULT_FACE_TUNING;
  }
}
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
  const [saved, setSaved] = useState(false);
  const [initialModel, setInitialModel] = useState(() => readModel(localStorage, original.id));
  const [model, setModel] = useState(initialModel);
  const [drafts, setDrafts] = useState<Partial<Record<Model, RalseiAppearanceConfig>>>({});
  const [faceDrafts, setFaceDrafts] = useState<Partial<Record<Model, FaceTuning>>>({});
  const [speech, setSpeech] = useState<Speech | null>(null);
  const [stageStatus, setStageStatus] = useState<StageStatus>("loading");
  const face = useMemo(() => faceDrafts[model] ?? storedFace(original.id, model), [faceDrafts, model, original.id]);
  const labels = controls[model];
  const appearance = useMemo(
    () =>
      drafts[model] ?? (model === "ralsei-classic" ? original.appearance : w.markAppearance(original, model)),
    [drafts, model, original, w]
  );
  const ralseiAppearance = drafts["ralsei-classic"] ?? original.appearance;
  const restoreTarget =
    model === "ralsei-classic"
      ? (DEFAULT_SPECIALIST_FLEET.find((item) => item.id === original.id)?.appearance ?? presets[model])
      : presets[model];
  const [local, setLocal] = useState<{ url: string; name: string }>();
  const [fileError, setFileError] = useState("");
  const picker = useRef<HTMLInputElement>(null);
  const request = useRef(0);
  useEffect(
    () => () => {
      request.current++;
    },
    []
  );
  useEffect(
    () => () => {
      if (local) URL.revokeObjectURL(local.url);
    },
    [local]
  );
  function persistModel(value: Model, palette?: RalseiAppearanceConfig) {
    try {
      if (palette && value !== "ralsei-classic") savePalette(localStorage, original.id, value, palette);
      saveModel(localStorage, original.id, value);
    } catch {
      setFileError("Model changed for this session. Device storage is unavailable.");
    }
  }
  function selectModel(value: string, reset = false) {
    if (!isModel(value)) return;
    request.current++;
    setFileError("");
    setLocal(undefined);
    setSpeech(null);
    if (reset) setDrafts({});
    setModel(value);
    if (!creating) persistModel(value);
    if (!reset && modelForStyle(variant) !== null) {
      const matched = styleForModel(value);
      setVariant(matched);
      if (!creating) w.chooseAvatar(original, matched);
    }
  }
  async function upload(file: File) {
    const version = ++request.current;
    try {
      await validateGlb(file);
      if (request.current !== version) return;
      setFileError("");
      setLocal({ url: URL.createObjectURL(file), name: file.name });
    } catch (error) {
      if (request.current === version)
        setFileError(error instanceof Error ? error.message : "Cannot read this file.");
    }
  }
  function choose(style: AvatarStyle) {
    setVariant(style);
    if (!creating) w.chooseAvatar(original, style);
    const matched = modelForStyle(style);
    if (matched && (local || matched !== model)) {
      request.current++;
      setFileError("");
      setLocal(undefined);
      setSpeech(null);
      setModel(matched);
      if (!creating) persistModel(matched);
    }
  }
  const [name, rename] = useState(creating ? "" : original.name);
  const [threshold, setThreshold] = useState(String(original.compaction.autoCompactAtTokens));
  const [demo, preview] = useState<BotVisualMood>("idle");

  function tuneFace(patch: Partial<FaceTuning>) {
    setSaved(false);
    setFaceDrafts({ ...faceDrafts, [model]: { ...face, ...patch } });
  }
  function persistFaces(id: string) {
    try {
      for (const [key, value] of Object.entries(faceDrafts)) if (isModel(key) && value) saveFace(localStorage, id, key, value);
    } catch {
      setFileError("Face changes last for this session. Device storage is unavailable.");
    }
  }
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
        if (await w.saveBot(next, creating, variant)) {
          setOriginal(next);
          setInitialStyle(variant);
          for (const [key, value] of Object.entries(drafts)) {
            if (isCharacter(key) && value) w.setPalette(next.id, key, value);
          }
          if (isCharacter(model)) w.setPalette(next.id, model, appearance);
          persistModel(model, appearance);
          persistFaces(next.id);
          setInitialModel(model);
          setSaved(true);
          done?.();
        }
      }}
    >
      <Stage
        model={model}
        source={local?.url ?? null}
        label={local?.name ?? models[model]}
        appearance={appearance}
        mood={mood}
        paused={paused}
        face={!local && isCompanionModel(model) ? face : undefined}
        speech={speech}
        onStatus={setStageStatus}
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
      <div className="model-picker">
        <label>
          3D model
          <select value={local ? "local" : model} onChange={(e) => selectModel(e.target.value)}>
            {Object.entries(models).map(([id, name]) => (
              <option key={id} value={id}>
                {name}
              </option>
            ))}
            {local && <option value="local">{local.name}</option>}
          </select>
        </label>
        <input
          hidden
          ref={picker}
          type="file"
          accept=".glb"
          aria-label="Local GLB file"
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = "";
            if (file) void upload(file);
          }}
        />
        <button className="pill" type="button" onClick={() => picker.current?.click()}>
          Load local .glb…
        </button>
        {fileError && <small role="alert">{fileError}</small>}
        {local && <small>Local preview only. Closing Studio restores {models[model]}.</small>}
      </div>
      <div className="avatar-picker">
        <div className="row">
          <h3>2D avatar</h3>
          <small>{variant === "ralsei" ? "Ralsei-Bot" : variant.replace("-", " ")}</small>
        </div>
        <div className="avatar-grid" role="group" aria-label="2D avatar">
          {avatarStyles.map((style) => (
            <button
              type="button"
              key={style}
              title={style === "ralsei" ? "Ralsei-Bot" : style.replace("-", " ")}
              aria-pressed={variant === style}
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
          {!local && (
            <>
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
              {isCompanionModel(model) && (
                <fieldset className="face-tuning">
                  <legend>Face</legend>
                  {faceControls.map(([key, label]) => {
                    const [min, max, step] = FACE_TUNING_LIMITS[key];
                    return (
                      <label key={key}>
                        {label}
                        <input
                          type="range"
                          min={min}
                          max={max}
                          step={step}
                          value={face[key]}
                          onChange={(e) => tuneFace({ [key]: Number(e.target.value) })}
                        />
                      </label>
                    );
                  })}
                  <div className="row">
                    <button type="button" className="pill" onClick={() => tuneFace(DEFAULT_FACE_TUNING)}>
                      Reset face
                    </button>
                    <button
                      type="button"
                      className="pill"
                      disabled={stageStatus !== "ready"}
                      title={stageStatus === "ready" ? undefined : "Available once the 3D companion is shown"}
                      onClick={() =>
                        setSpeech({ id: (speech?.id ?? 0) + 1, text: `Hola, soy ${name.trim() || models[model]}. ¿En qué te ayudo hoy?` })
                      }
                    >
                      Preview lip sync
                    </button>
                  </div>
                  <small>The 3D model keeps its own textures. Colors style the 2D avatar and the aura.</small>
                </fieldset>
              )}
            </>
          )}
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
                setFaceDrafts({});
                setVariant(initialStyle);
                if (!creating) w.chooseAvatar(original, initialStyle);
                selectModel(initialModel, true);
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
              Avatar and model settings stay on this device. Other preview changes last until you connect or
              reload.
            </small>
          )}
        </div>
      </details>
    </form>
  );
}
