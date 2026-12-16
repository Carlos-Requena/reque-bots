import { Group } from "three";
import type { BotVisualMood, RalseiAppearanceConfig } from "@requena-bots/shared";
import type { Character } from "../preferences.js";
import { group } from "./shapes.js";
import { materials } from "./clay.js";
import { hairstyle } from "./hair.js";
import { portrait } from "./portrait.js";
import { outfit } from "./outfit.js";
import { explosionStaff, instrument, tablet, wizardHat } from "./props.js";

export function createCharacter(id: Character) {
  const body = new Group();
  const figure = group(body);
  const mage = id === "megumin";
  if (mage) figure.scale.setScalar(0.881);
  const head = group(figure, 0, 2.718, 0);
  const m = materials(id);
  const { eyes, smile, open } = portrait(head, m, id);
  const tails = hairstyle(head, m, id);
  const { hands, feet, coat, mantle } = outfit(figure, m, id);
  const wizard = mage ? wizardHat(head, m) : undefined;
  const right = hands[1];
  const orb = mage && right ? explosionStaff(right.hand, m) : undefined;
  const accessory =
    wizard?.hat ?? (id === "mihari" ? tablet(figure, m) : instrument(figure, m, id === "mio"));
  function paint(config: RalseiAppearanceConfig) {
    const alternate = config.furVariant === "shadow";
    m.hair.color.set(config.heartColor);
    m.iris.color.set(config.glassesColor);
    m.light.color.copy(m.iris.color).multiplyScalar(2.06);
    m.hair.emissive.copy(m.hair.color).multiplyScalar(0.205);
    m.accent.color.set(config.scarfColor);
    m.prop.color.set(config.hatColor);
    m.cloth.color.set(config.robeColor);
    m.blush.emissive.set("#501222");
    if (mantle && orb) {
      mantle.cloth.color.copy(m.prop.color);
      m.lining.color.set(alternate ? "#ac2e42" : "#6b5973");
      orb.color.copy(m.iris.color);
      orb.emissive.copy(m.iris.color);
      if (alternate) mantle.cloth.color.copy(m.cloth.color);
    } else if (id === "mihari" && coat) {
      coat.visible = !alternate;
      m.lining.color.set("#c5a8e0");
    } else {
      m.skirt.color.set(alternate ? (id === "azusa" ? "#753749" : "#354568") : "#9aa4b8");
      if (alternate) m.cloth.color.multiplyScalar(0.47);
    }
  }

  function pose(
    mood: BotVisualMood,
    amount: number,
    t: number,
    beat: number,
    hop: number,
    blink: number,
    lookX: number,
    lookY: number,
    ease: (value: number, target: number) => number
  ) {
    const happy = mood === "happy",
      error = mood === "error",
      thinking = mood === "thinking",
      working = mood === "working",
      alert = mood === "waiting_approval";
    accessory.visible = amount > 0.01;
    accessory.scale.setScalar(Math.max(0.001, amount));
    if (wizard) {
      figure.scale.setScalar(1 - 0.119 * Math.max(0, Math.min(1, amount)));
      wizard.tassel.rotation.z = -2.044 + 0.157 * beat + hop * 0.35;
    } else {
      accessory.rotation.z = (id === "mihari" ? 0.211 : 0) + 0.022 * beat + 0.041 * hop;
    }
    const lift = happy
      ? 1 + hop * 0.15
      : alert
        ? 0.48
        : working
          ? 0.245
          : thinking
            ? 0.176
            : error
              ? -0.239
              : 0;
    hands.forEach(({ pose }, i) => pose(amount, lift, working ? beat : beat * 0.286 + i * 0.046));
    tails.forEach((tail, i) => {
      const s = i === 0 ? -1 : 1;
      tail.rotation.z = ease(tail.rotation.z, s * (0.041 * beat + lift * 0.091));
      tail.rotation.x = ease(tail.rotation.x, 0.084 * Math.sin(t * 3 + i) + hop * 0.131);
    });
    feet.forEach((foot, i) => {
      foot.rotation.x = ease(foot.rotation.x, happy ? (i === 0 ? -0.221 : 0.367) * hop : 0);
    });
    if (mantle) mantle.cape.rotation.x = 0.076 + 0.051 * beat + hop * 0.196;
    for (const { gaze, pupil, s, happy: arc, dizzy, brow } of eyes) {
      arc.visible = happy;
      dizzy.visible = error;
      pupil.visible = !happy && !error;
      pupil.scale.set(alert ? 1.04 : 1, blink * (alert ? 1.04 : working ? 0.898 : 1), 1);
      gaze.position.x = ease(gaze.position.x, -s * 0.018 + (thinking ? -0.032 : lookX * 0.034));
      gaze.position.y = ease(gaze.position.y, thinking ? 0.029 : lookY * 0.023);
      brow.rotation.z = ease(
        brow.rotation.z,
        s * (error ? -0.376 : working ? 0.298 : thinking ? 0.278 * s : mage ? 0.237 : 0.012)
      );
      brow.position.y = ease(brow.position.y, 0.021 + (alert || (thinking && s === 1) ? 0.04 : 0));
    }
    m.blush.emissiveIntensity = ease(m.blush.emissiveIntensity, happy ? 2.16 : 0.51);
    open.visible = happy || alert || error || (!mage && !thinking && !working);
    open.scale.setScalar(happy ? 1.204 : error || alert ? 0.69 : 0.95);
    smile.visible = !open.visible;
  }
  return { body, head, accessory, eyes, tails, paint, pose };
}
