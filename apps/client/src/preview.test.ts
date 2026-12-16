import { Box3, BoxGeometry, Group, Mesh, MeshStandardMaterial, Texture, Vector3 } from "three";
import { disposeTree, normalizeModel, sway } from "./scene/glbModel.js";
import { describe, expect, it } from "vitest";
import {
  BotProfileSchema,
  CONTEXT_COMPACTION_DEFAULT_TOKENS as contextLimit,
  BotVisualMoodSchema,
  RalseiAppearanceSchema,
  SubscriptionProviderSchema
} from "@requena-bots/shared";
import { colors, fleet, initialTokens, moods, tokenLabel, updateTokens } from "./preview.js";
import { createBot } from "./scene/model.js";
import { motion } from "./scene/motion.js";

describe("client preview", () => {
  it("has five distinct and valid specialist presets spanning all providers", () => {
    expect(new Set(fleet.map((bot) => bot.id)).size).toBe(5);
    expect(new Set(fleet.map((bot) => JSON.stringify(bot.appearance))).size).toBe(5);
    expect(new Set(fleet.map((bot) => bot.provider))).toEqual(new Set(SubscriptionProviderSchema.options));
    for (const bot of fleet) {
      expect(BotProfileSchema.parse(bot)).toEqual(bot);
      expect(RalseiAppearanceSchema.parse(bot.appearance)).toEqual(bot.appearance);
    }
  });
  it("covers every configurable color and activity", () => {
    expect(Object.keys(colors).sort()).toEqual(
      RalseiAppearanceSchema.keyof()
        .options.filter((key) => key.endsWith("Color"))
        .sort()
    );
    expect(Object.keys(moods)).toEqual(BotVisualMoodSchema.options);
    for (const mood of Object.values(moods)) expect(mood.length).toBeGreaterThan(0);
  });
  it("compacts at the shared cap and can start a fresh session", () => {
    expect(tokenLabel(initialTokens)).toBe("18.4K");
    expect(tokenLabel(contextLimit)).toBe("58K");
    expect(updateTokens(initialTokens, "compact")).toBe(4600);
    expect(updateTokens(contextLimit - 2, 1)).toBe(contextLimit - 1);
    expect(updateTokens(contextLimit - 2, 2)).toBe(14500);
    expect(updateTokens(initialTokens, "new")).toBe(0);
    expect(tokenLabel(0)).toBe("0");
  });
});

describe("companion rig", () => {
  it("animates every mood and settles both hat transitions without WebGL", () => {
    const bot = createBot();
    const animate = motion(bot, false);
    for (const mood of BotVisualMoodSchema.options) {
      animate(0, 1 / 60, mood, false, 0, 0, false);
      expect(bot.eyes.every((eye) => eye.happy.visible === (mood === "happy"))).toBe(true);
      expect(bot.eyes.every((eye) => eye.dizzy.visible === (mood === "error"))).toBe(true);
    }
    for (const target of [true, false]) {
      for (let i = 0; i < 120; i++) animate(i / 60, 1 / 60, "idle", target, 0, 0, false);
      expect(bot.hat.visible).toBe(target);
      expect(bot.hat.scale.y).toBeCloseTo(Number(target), 2);
      expect(bot.horns.scale.y).toBeCloseTo(Number(!target), 2);
    }
    bot.body.updateMatrixWorld();
    bot.body.traverse((part) => expect(part.matrixWorld.elements.every(Number.isFinite)).toBe(true));
  });
});

it("grounds and centers imported meshes, reacts to six moods and releases shared resources once", () => {
  const root = new Group();
  const geometry = new BoxGeometry(2, 4, 2);
  const texture = new Texture();
  const material = new MeshStandardMaterial({ map: texture, metalness: 1 });
  const part = new Mesh(geometry, material);
  part.position.set(6, -8, 3);
  root.add(part, part.clone());
  const { body } = normalizeModel(root);
  const box = new Box3().setFromObject(body);
  expect(box.min.y).toBeCloseTo(0);
  expect(box.max.y).toBeCloseTo(1.68);
  expect(box.getCenter(new Vector3()).x).toBeCloseTo(0);
  expect(box.getCenter(new Vector3()).z).toBeCloseTo(0);
  expect(material.metalness).toBeLessThan(0.1);
  const poses = BotVisualMoodSchema.options.map((mood) => {
    const pivot = new Group();
    sway(pivot, 0.3, 0.04, mood, false);
    pivot.updateMatrix();
    return pivot.matrix.elements.join();
  });
  expect(new Set(poses).size).toBe(6);
  const released: string[] = [];
  geometry.addEventListener("dispose", () => released.push("geometry"));
  material.addEventListener("dispose", () => released.push("material"));
  texture.addEventListener("dispose", () => released.push("texture"));
  disposeTree(body);
  expect(released).toEqual(["geometry", "material", "texture"]);
});
