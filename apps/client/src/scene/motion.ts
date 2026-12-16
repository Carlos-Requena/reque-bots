import type { createCharacter } from "./character.js";
import { MathUtils } from "three";
import type { BotVisualMood } from "@requena-bots/shared";
import type { createBot } from "./model.js";

export function motion(bot: ReturnType<typeof createBot | typeof createCharacter>, wearingHat: boolean) {
  let hat = Number(wearingHat);
  let hatVelocity = 0;
  let nextBlink = 2.8;
  return function animate(
    t: number,
    dt: number,
    mood: BotVisualMood,
    targetHat: boolean,
    lookX: number,
    lookY: number,
    reduced: boolean
  ) {
    const { head, body } = bot;
    const happy = mood === "happy";
    const curious = mood === "thinking";
    const alert = mood === "waiting_approval";
    const active = mood === "working";
    const worried = mood === "error";
    const beat = Math.sin(t * (active ? 9 : alert ? 4 : 2.6));
    const hop = happy ? Math.pow(Math.max(0, Math.sin(t * 5)), 1.6) : 0;
    const ease = (value: number, target: number) =>
      reduced ? target : MathUtils.damp(value, target, 10, dt);
    hatVelocity = reduced ? 0 : hatVelocity + ((Number(targetHat) - hat) * 190 - 18 * hatVelocity) * dt;
    hat = reduced ? Number(targetHat) : hat + hatVelocity * dt;
    body.position.y = ease(body.position.y, 0.026 + 0.021 * beat + 0.274 * hop + (alert ? 0.059 : 0));
    body.rotation.x = ease(body.rotation.x, active ? 0.104 : worried ? 0.061 : 0);
    body.scale.y = ease(body.scale.y, 1 + 0.009 * beat + (alert ? 0.024 : 0));
    head.rotation.z = ease(head.rotation.z, curious ? 0.203 : happy ? -0.1 : -0.04 + 0.02 * beat);
    head.rotation.y = ease(
      head.rotation.y,
      worried ? 0.152 * Math.sin(t * 10) : curious ? -0.156 : lookX * 0.216
    );
    head.rotation.x = ease(
      head.rotation.x,
      curious ? -0.163 : alert ? -0.119 : active ? -0.062 : -0.054 - lookY * 0.12
    );
    if (t > nextBlink + 0.16) nextBlink = t + 2.1 + Math.random() * 3;
    const blink = t < nextBlink ? 1 : Math.max(0.056, Math.abs((t - nextBlink) / 0.08 - 1));
    if ("pose" in bot) {
      bot.pose(mood, hat, t, beat, hop, blink, lookX, lookY, ease);
      return 0;
    }
    const { ears, eyes, paws, tail } = bot;
    bot.hat.visible = hat > 0.01;
    bot.hat.scale.setScalar(Math.max(0.001, hat));
    bot.horns.scale.setScalar(Math.max(0.001, 1 - hat));
    bot.tuft.position.z = 0.392 + 0.347 * hat;
    bot.tuft.position.y = 0.711 - 0.196 * hat;
    bot.tuft.scale.setScalar(1 - 0.49 * hat);
    bot.tuft.rotation.x = 0.771 * hat;
    tail.rotation.z = 0.099 * Math.sin(t * 3) - 0.081 - hop * 0.317;
    for (const [i, eye] of eyes.entries()) {
      const { s, pupil, gaze, brow, cheek } = eye;
      eye.dizzy.visible = worried;
      eye.happy.visible = happy;
      pupil.visible = !happy && !worried;
      pupil.scale.set(alert ? 1.26 : active ? 0.84 : 1, blink * (alert ? 1.22 : active ? 0.79 : 1), 1);
      gaze.position.x = ease(gaze.position.x, -0.035 * s + (curious ? -0.07 : lookX * 0.063));
      gaze.position.y = ease(gaze.position.y, curious ? 0.078 : lookY * 0.06);
      brow.rotation.z = ease(
        brow.rotation.z,
        s * (worried ? -0.39 : active ? 0.47 : curious ? 0.27 * s : 0.06)
      );
      brow.position.y = ease(brow.position.y, 0.54 + (alert || (curious && s === 1) ? 0.069 : 0));
      cheek.scale.x = ease(cheek.scale.x, happy ? 0.217 : 0.159);
      const ear = ears[i];
      const paw = paws[i];
      const lift = happy
        ? 0.508 + hop * 0.155
        : worried
          ? -0.26
          : alert
            ? 0.29
            : active
              ? 0.16
              : curious
                ? 0.17 * s
                : 0;
      if (ear) ear.rotation.z = ease(ear.rotation.z, s * (lift + beat * (active ? 0.145 : 0.053)));
      if (paw) {
        paw.rotation.z = ease(paw.rotation.z, s * (happy ? 1.736 + beat * 0.16 : alert ? 0.79 : 0.445));
        paw.rotation.x = ease(
          paw.rotation.x,
          active ? -1.02 + s * beat * 0.425 : curious && s === -1 ? -1.51 : -0.324
        );
      }
    }
    bot.blush.emissiveIntensity = ease(bot.blush.emissiveIntensity, happy ? 2.4 : 0.72);
    bot.open.visible = happy || alert || worried;
    bot.open.scale.setScalar(happy ? 1.16 : 0.55);
    bot.smile.visible = !bot.open.visible;
    return hat;
  };
}
