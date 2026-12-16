import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { BotVisualMoodSchema, DEFAULT_RALSEI_APPEARANCE as appearance } from "@requena-bots/shared";
import { BotMark } from "./Avatar.js";
import { avatarStyles, readAvatar, saveAvatar } from "./preferences.js";
import { fleet } from "./preview.js";

describe("animated avatar styles", () => {
  it("uses a distinct silhouette and named animation for every style", () => {
    const paths = avatarStyles.map((variant) => {
      const svg = renderToStaticMarkup(<BotMark variant={variant} appearance={appearance} />);
      expect(svg).toContain(`animation-name:${variant}`);
      expect(svg).toContain('class="gaze"');
      const path = svg.match(/<path d="([^"]+)"/)?.[1];
      expect(path).toBeDefined();
      return path;
    });
    expect(new Set(paths).size).toBe(10);
  });
  it.each(avatarStyles)("renders %s with two expressive eyes for each activity", (variant) => {
    for (const mood of BotVisualMoodSchema.options) {
      const svg = renderToStaticMarkup(<BotMark variant={variant} appearance={appearance} mood={mood} />);
      expect(svg).toContain(`class="mark ${variant}"`);
      expect(svg).toContain(`data-mood="${mood}"`);
      expect(svg.match(/class="pupil"/g)).toHaveLength(2);
      expect(svg.match(/class="arch"/g)).toHaveLength(2);
    }
  });
  it("keeps glasses and scarf across light horns and shadow hat appearances", () => {
    const shadow = { ...appearance, furVariant: "shadow", wearingHat: true, hatColor: "#42ba82" } as const;
    const light = renderToStaticMarkup(<BotMark appearance={appearance} />);
    const hat = renderToStaticMarkup(<BotMark appearance={shadow} />);
    for (const svg of [light, hat]) {
      expect(svg.match(/<circle/g)).toHaveLength(2);
      expect(svg).toContain(appearance.scarfColor);
      expect(svg).toContain(appearance.glassesColor);
    }
    expect(light).toContain("#fa92a4");
    expect(hat).not.toContain("#fa92a4");
    expect(hat).toContain(shadow.hatColor);
    expect(hat).toContain("#363441");
  });
  it("uses the filmstrip palette by default and respects custom robe color and contrast", () => {
    const render = (robeColor: string) =>
      renderToStaticMarkup(<BotMark variant="bean-grin" appearance={{ ...appearance, robeColor }} />);
    expect(render(appearance.robeColor)).toContain("#3b7ff4");
    expect(render("#070821")).toContain("#070821");
    expect(render("#070821")).toContain('color="white"');
  });
  it("restores validated preferences independently of roster ordering", () => {
    const values = new Map<string, string>();
    const storage = {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => values.set(key, value)
    };
    expect(Object.fromEntries(fleet.map(({ id }) => [id, readAvatar(storage, id).variant]))).toEqual({
      research: "ralsei",
      copy: "ralsei",
      code: "bean-grin",
      design: "clover-spin",
      ops: "squircle-hop"
    });
    for (const variant of avatarStyles) saveAvatar(storage, variant, { variant, appearance });
    for (const variant of avatarStyles) expect(readAvatar(storage, variant)).toEqual({ variant, appearance });
    for (const value of ["{", '{"variant":"constructor","appearance":{"robeColor":"invalid"}}']) {
      expect(readAvatar({ getItem: () => value }, "code")).toEqual({
        variant: "bean-grin",
        appearance: undefined
      });
    }
  });
});
