import { describe, expect, it } from "vitest";
import {
  characterIconUrl, defaultCharacterSelection, isNightHour, resolveVideoCharacter
} from "./characterSchedule.js";
import { readVideoCharacter, readVideoCharacterSelection, saveVideoCharacterSelection } from "../preferences.js";

describe("local character schedule", () => {
  it.each([
    [0, 0, true], [5, 59, true], [6, 0, false], [12, 30, false], [20, 59, false], [21, 0, true], [23, 59, true]
  ] as const)("uses local time at %i:%i", (hour, minute, night) => {
    const now = new Date(2026, 6, 1, hour, minute);
    const expected = night ? "azusa-sleepy" : "azusa";
    expect(isNightHour(now)).toBe(night);
    expect(resolveVideoCharacter("azusa-auto", now)).toBe(expected);
    expect(readVideoCharacter({ getItem: () => null }, "azusa", now)).toBe(expected);
    expect(characterIconUrl(expected)).toBe("/avatars/" + expected + "/icon.png");
    for (const pinned of ["azusa", "azusa-sleepy", "mihari", "mio"] as const)
      expect(resolveVideoCharacter(pinned, now)).toBe(pinned);
  });
  it("keeps manual picks and migrates legacy selections once", () => {
    const data = new Map<string, string>();
    const storage = {
      getItem: (key: string) => data.get(key) ?? null,
      setItem: (key: string, value: string) => data.set(key, value)
    };
    for (const id of ["mihari", "mio", "azusa", "custom"]) {
      const expected = id === "mihari" || id === "mio" ? id : "azusa-auto";
      expect(defaultCharacterSelection(id)).toBe(expected);
      expect(readVideoCharacterSelection(storage, id)).toBe(expected);
    }
    data.set("requena.model.azusa", "mihari");
    expect(readVideoCharacterSelection(storage, "azusa")).toBe("mihari");
    data.delete("requena.model.azusa");
    expect(readVideoCharacterSelection(storage, "azusa")).toBe("mihari");
    for (const id of ["mio", "azusa", "azusa-sleepy", "azusa-auto"] as const) {
      saveVideoCharacterSelection(storage, "azusa", id);
      expect(readVideoCharacterSelection(storage, "azusa")).toBe(id);
    }
    expect(readVideoCharacterSelection({ getItem: () => "broken" }, "mihari")).toBe("mihari");
  });
});
