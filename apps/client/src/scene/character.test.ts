import { Box3, Mesh, Vector3 } from "three";
import { describe, expect, it } from "vitest";
import { BotVisualMoodSchema, RalseiAppearanceSchema } from "@requena-bots/shared";
import { presets, controls, readPalette, savePalette, type ProceduralCharacter } from "../preferences.js";
import { colors } from "../preview.js";
import { createCharacter } from "./character.js";
import { disposeTree } from "./glbModel.js";
import { motion } from "./motion.js";

const characters: ProceduralCharacter[] = ["megumin", "mio"];
describe("procedural companions", () => {
  it("isolates each bot and character and rejects incomplete or malformed palettes", () => {
    const store = new Map<string, string>();
    const storage = {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => store.set(key, value)
    };
    const custom = { ...presets.mio, hatColor: "#551245", wearingHat: false };
    savePalette(storage, "azusa", "mio", custom);
    expect(readPalette(storage, "azusa", "mio")).toEqual(custom);
    expect(readPalette(storage, "azusa", "azusa")).toEqual(presets.azusa);
    expect(readPalette(storage, "mio", "mio")).toEqual(presets.mio);
    for (const bad of ["{", "{}", JSON.stringify({ ...custom, robeColor: "invalid" })])
      expect(readPalette({ getItem: () => bad }, "azusa", "mio")).toEqual(presets.mio);
  });
  it.each(characters)("animates %s and settles changes with and without motion", (id) => {
    const preset = presets[id];
    expect(RalseiAppearanceSchema.parse(preset)).toEqual(preset);
    expect(Object.keys(controls[id].colors).sort()).toEqual(Object.keys(colors).sort());
    const rig = createCharacter(id);
    try {
      rig.paint(preset);
      const animate = motion(rig, preset.wearingHat);
      animate(0, 0, "idle", true, 0, 0, true);
      rig.body.traverse((node) => {
        if (!(node instanceof Mesh)) return;
        const pos = node.geometry.getAttribute("position");
        const norm = node.geometry.getAttribute("normal");
        expect(pos).toBeDefined();
        expect(norm).toBeDefined();
        let maxAbs = 0;
        for (let i = 0; i < pos.count; i++) {
          const x = pos.getX(i),
            y = pos.getY(i),
            z = pos.getZ(i);
          expect(Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z)).toBe(true);
          maxAbs = Math.max(maxAbs, Math.abs(x), Math.abs(y), Math.abs(z));
        }
        expect(maxAbs).toBeGreaterThan(0.01);
      });
      const size = new Box3().setFromObject(rig.body, true).getSize(new Vector3());
      expect(size.y).toBeGreaterThan(3.75);
      expect(size.y).toBeLessThan(4.2);
      expect(rig.eyes).toHaveLength(id === "megumin" ? 1 : 2);
      for (const mood of BotVisualMoodSchema.options) {
        animate(0.25, 0.02, mood, true, 0.9, 0.7, false);
        for (const eye of rig.eyes) {
          expect(eye.happy.visible).toBe(mood === "happy");
          expect(eye.dizzy.visible).toBe(mood === "error");
          expect(eye.pupil.visible).toBe(!["happy", "error"].includes(mood));
        }
      }
      animate(2.7, 0, "idle", true, 0, 0, true);
      const center = rig.eyes.map((eye) => eye.gaze.position.x);
      animate(2.88, 0.03, "idle", true, 1, 1, false);
      expect(
        rig.eyes.every((eye, i) => eye.pupil.scale.y < 0.1 && eye.gaze.position.x > (center[i] ?? Infinity))
      ).toBe(true);
      rig.paint({ ...preset, furVariant: "shadow" });
      for (const enabled of [false, true]) {
        for (let i = 0; i < 120; i++) animate(3 + i / 60, 1 / 60, "idle", enabled, 0, 0, false);
        expect(rig.accessory.visible).toBe(enabled);
        expect(rig.accessory.scale.x).toBeCloseTo(Number(enabled), 2);
      }
      animate(0, 0, "thinking", false, 0, 0, true);
      expect(rig.accessory.visible).toBe(false);
      rig.body.updateMatrixWorld();
      rig.body.traverse((node) => expect(node.matrixWorld.elements.every(Number.isFinite)).toBe(true));
    } finally {
      disposeTree(rig.body);
    }
  });
});
