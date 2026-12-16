import { useEffect, useRef, useState } from "react";
import { RotateCcw } from "lucide-react";
import {
  BotProfileSchema,
  BotVisualMoodSchema,
  CONTEXT_COMPACTION_MAX_TOKENS,
  CONTEXT_COMPACTION_MIN_TOKENS,
  SubscriptionProviderSchema,
  type BotVisualMood,
  type RalseiAppearanceConfig
} from "@requena-bots/shared";
import { BotMark } from "./Avatar.js";
import {
  avatarStyles,
  isModel,
  models,
  readModel,
  saveModel,
  validateGlb,
  type AvatarStyle,
  type Model
} from "./preferences.js";
import { Stage } from "./Stage.js";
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
  const [initialStyle, setInitialStyle] = useState<AvatarStyle>(
    () => w.variants.get(original.id) ?? "ralsei"
  );
  const [variant, setVariant] = useState(initialStyle);
  const [saved, setSaved] = useState(false);
  const [initialModel, setInitialModel] = useState(() => readModel(localStorage, original.id));
  const [model, setModel] = useState(initialModel);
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
  function persistModel(value: Model) {
    try {
      saveModel(localStorage, original.id, value);
    } catch {
      setFileError("Model changed for this session. Device storage is unavailable.");
    }
  }
  function selectModel(value: string) {
    if (!isModel(value)) return;
    request.current++;
    setFileError("");
    setLocal(undefined);
    setModel(value);
    if (!creating) persistModel(value);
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
  const classic = !local && model === "ralsei-classic";
  const source =
    local?.url ?? (classic ? null : "/models/" + (model === "ralsei-3d" ? "ralsei" : model) + ".glb");
  function choose(style: AvatarStyle) {
    setVariant(style);
    if (!creating) w.chooseAvatar(original, style);
  }
  const [name, rename] = useState(creating ? "" : original.name);
  const [threshold, setThreshold] = useState(String(original.compaction.autoCompactAtTokens));
  const [demo, preview] = useState<BotVisualMood>("idle");
  const { appearance } = bot;
  function paint(patch: Partial<RalseiAppearanceConfig>) {
    setSaved(false);
    edit({ ...bot, appearance: { ...appearance, ...patch } });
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
          name: name.trim(),
          roleTitle: bot.roleTitle.trim(),
          compaction: { ...bot.compaction, autoCompactAtTokens: Number(threshold) }
        };
        if (await w.saveBot(next, creating, variant)) {
          setOriginal(next);
          setInitialStyle(variant);
          persistModel(model);
          setInitialModel(model);
          setSaved(true);
          done?.();
        }
      }}
    >
      <Stage
        source={source}
        label={local?.name ?? models[model]}
        appearance={appearance}
        mood={mood}
        paused={paused}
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
        {!classic && (
          <small>
            {local
              ? "Local preview only. Closing Studio restores " + models[model] + "."
              : "These v1.0 models have fixed colors. Preview a replacement .glb up to 40 MB."}
          </small>
        )}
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
                appearance={appearance}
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
          {classic && (
            <>
              <div className="row">
                <div className="segment" role="group" aria-label="Fur">
                  {(["light", "shadow"] as const).map((furVariant) => (
                    <button
                      type="button"
                      key={furVariant}
                      aria-pressed={appearance.furVariant === furVariant}
                      onClick={() => paint({ furVariant })}
                    >
                      {furVariant === "light" ? "Light" : "Shadow"}
                    </button>
                  ))}
                </div>
                <label className="switch">
                  Wizard hat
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
                    {colors[key]}
                  </label>
                ))}
              </div>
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
                choose(initialStyle);
                selectModel(initialModel);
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
              Avatar settings stay on this device. Other preview changes last until you connect or reload.
            </small>
          )}
        </div>
      </details>
    </form>
  );
}
