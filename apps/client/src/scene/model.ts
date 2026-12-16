import { ExtrudeGeometry, Group, MeshBasicMaterial, MeshStandardMaterial, Shape, TorusGeometry } from "three";
import type { RalseiAppearanceConfig } from "@requena-bots/shared";
import { ball, group, line, loft, mesh } from "./shapes.js";

function clay(color: string, roughness = 0.78) {
  return new MeshStandardMaterial({ color, roughness });
}

function materials() {
  return {
    fur: clay("#fff9f3"),
    ink: clay("#281f2b", 0.36),
    gold: clay("#ffce64", 0.3),
    pink: clay("#ff9da8"),
    blush: clay("#ff95a8"),
    white: new MeshBasicMaterial({ color: 0xffffff }),
    mouth: clay("#4e273c"),
    tongue: clay("#ff829a"),
    hatColor: clay("#ffffff"),
    robeColor: clay("#ffffff"),
    heartColor: clay("#ffffff"),
    glassesColor: clay("#ffffff", 0.27),
    scarfColor: clay("#ffffff"),
    lens: new MeshBasicMaterial({ color: 0xd5ffff, transparent: true, opacity: 0.065, depthWrite: false }),
    shine: new MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.66, depthWrite: false })
  };
}
type Palette = ReturnType<typeof materials>;
const sides = [-1, 1];

function face(head: Group, m: Palette) {
  const eyes = sides.map((s) => {
    const frame = group(head, s * 0.464, 0.023, 0.893);
    frame.rotation.y = s * 0.265;
    mesh(frame, new TorusGeometry(0.425, 0.034, 12, 72), m.glassesColor);
    ball(frame, m.lens, 0, 0, 0, 0.413, 0.413, 0.053);
    line(frame, m.shine, 0.012, [-0.315, 0.17, 0.035], [-0.248, 0.26, 0.04], [-0.163, 0.321, 0.035]);
    line(frame, m.glassesColor, 0.022, [s * 0.41, 0.05, 0], [s * 0.56, 0.08, -0.24], [s * 0.59, 0.01, -0.63]);
    const cheek = ball(head, m.blush, s * 0.634, -0.417, 0.65, 0.178, 0.083, 0.049);
    cheek.rotation.set(0.386, s * 0.47, s * 0.06);
    const gaze = group(frame, -0.035 * s, 0.005, -0.026);
    const pupil = group(gaze);
    ball(pupil, m.ink, 0, 0, 0, 0.123, 0.212, 0.072);
    ball(pupil, m.white, -0.038, 0.094, 0.061, 0.041);
    ball(pupil, m.white, 0.043, -0.067, 0.066, 0.018);
    const happy = line(gaze, m.ink, 0.035, [-0.145, -0.038, 0.052], [0, 0.09, 0.06], [0.145, -0.038, 0.052]);
    const dizzy = group(gaze);
    for (const sign of sides) {
      line(dizzy, m.ink, 0.029, [-0.11, sign * 0.115, 0.045], [0, 0, 0.06], [0.11, -sign * 0.115, 0.045]);
    }
    const brow = line(head, m.ink, 0.021, [-0.112, 0, 0], [0, 0.04, 0.012], [0.112, 0, 0]);
    brow.position.set(s * 0.451, 0.54, 0.674);
    brow.rotation.y = s * 0.34;
    return { s, gaze, pupil, happy, dizzy, brow, cheek };
  });
  line(head, m.glassesColor, 0.027, [-0.077, 0.023, 0.99], [0, 0.049, 1.008], [0.077, 0.023, 0.99]);
  ball(head, m.ink, 0, -0.213, 0.887, 0.057, 0.032, 0.039);
  const smile = group(head, 0, -0.321, 0.862);
  for (const s of sides) {
    line(smile, m.ink, 0.018, [0, 0, 0], [s * 0.08, -0.045, 0], [s * 0.163, 0.008, -0.006]);
    loft(smile, m.white, [
      [-0.093, 0, 0, s * 0.105, 0.005],
      [-0.05, 0.03, 0.017, s * 0.11, 0.007],
      [-0.031, 0.03, 0.016, s * 0.113, 0.003]
    ]);
  }
  const open = group(head, 0, -0.386, 0.842);
  ball(open, m.mouth, 0, 0, 0, 0.166, 0.122, 0.043);
  ball(open, m.tongue, 0, -0.055, 0.031, 0.106, 0.056, 0.021);
  for (const s of sides) {
    loft(open, m.white, [
      [0, 0, 0, s * 0.084, 0.05],
      [0.075, 0.037, 0.02, s * 0.092, 0.045],
      [0.09, 0, 0, s * 0.094, 0.04]
    ]);
  }
  head.traverse((part) => {
    if (part !== head) part.castShadow = false;
  });
  return { eyes, smile, open };
}

function hair(head: Group, m: Palette) {
  const horns = group(head);
  const ears = sides.map((s) => {
    loft(horns, m.pink, [
      [0.68, 0, 0, s * 0.55],
      [0.815, 0.188, 0.161, s * 0.57],
      [1.04, 0.151, 0.132, s * 0.61],
      [1.245, 0.084, 0.085, s * 0.58],
      [1.39, 0.022, 0.023, s * 0.49],
      [1.402, 0, 0, s * 0.474]
    ]);
    const ear = group(head, s * 0.9, 0.38, 0);
    loft(ear, m.fur, [
      [-1.28, 0, 0, s * 0.414, 0.05],
      [-1.215, 0.214, 0.15, s * 0.433, 0.06],
      [-1, 0.317, 0.225, s * 0.442, 0.045],
      [-0.659, 0.302, 0.233, s * 0.353],
      [-0.174, 0.227, 0.2, s * 0.128],
      [0.066, 0.129, 0.15],
      [0.12, 0, 0]
    ]);
    for (let i = 0; i < 2; i++) {
      const x = s * (0.852 - i * 0.133);
      const y = -0.423 - i * 0.231;
      loft(
        head,
        m.fur,
        [
          [y - 0.244, 0, 0, x, 0.2],
          [y - 0.15, 0.202, 0.176, x, 0.24],
          [y, 0.254, 0.215, x, 0.234],
          [y + 0.09, 0.226, 0.173, x, 0.21],
          [y + 0.168, 0, 0, x, 0.18]
        ],
        0,
        0.06
      );
    }
    return ear;
  });
  const tuft = group(head, 0, 0.711, 0.392);
  loft(tuft, m.fur, [
    [-0.136, 0, 0, 0.04, 0.236],
    [-0.026, 0.218, 0.153, 0.033, 0.171],
    [0.149, 0.235, 0.21, -0.022, 0.076],
    [0.34, 0.129, 0.138, -0.115],
    [0.524, 0.022, 0.022, -0.159, -0.075],
    [0.541, 0, 0, -0.159, -0.08]
  ]);
  loft(tuft, m.fur, [
    [-0.13, 0, 0, 0.026, 0.228],
    [0, 0.153, 0.119, 0.135, 0.142],
    [0.16, 0.101, 0.084, 0.222, 0.077],
    [0.292, 0, 0, 0.307]
  ]);
  const hat = group(head, 0, 0.833, 0);
  loft(
    hat,
    m.hatColor,
    [
      [-0.081, 0, 0],
      [-0.077, 1.31, 1.02],
      [-0.041, 1.595, 1.184],
      [0.02, 1.64, 1.22],
      [0.088, 1.55, 1.16],
      [0.162, 0.987, 0.838],
      [0.24, 0, 0]
    ],
    0,
    0.081
  );
  loft(hat, m.hatColor, [
    [0, 0.96, 0.8],
    [0.27, 0.935, 0.78],
    [0.659, 0.693, 0.603, -0.065],
    [1.05, 0.435, 0.409, -0.048, -0.039],
    [1.313, 0.236, 0.241, 0.077, -0.05],
    [1.492, 0.075, 0.103, 0.256, -0.086],
    [1.533, 0, 0, 0.36, -0.09]
  ]);
  for (const s of sides) {
    loft(hat, m.hatColor, [
      [0.035, 0.23, 0.22, s * 0.735],
      [0.262, 0.236, 0.216, s * 0.763],
      [0.562, 0.157, 0.165, s * 0.813],
      [0.811, 0.067, 0.067, s * 0.786],
      [0.942, 0, 0, s * 0.721]
    ]);
  }
  loft(
    hat,
    m.scarfColor,
    [
      [0.139, 0.94, 0.79],
      [0.177, 0.973, 0.829],
      [0.25, 0.962, 0.81],
      [0.284, 0.928, 0.775]
    ],
    0,
    0.031
  );
  return { horns, ears, tuft, hat };
}

function outfit(body: Group, m: Palette) {
  loft(
    body,
    m.robeColor,
    [
      [0.314, 0, 0],
      [0.318, 0.658, 0.535],
      [0.366, 0.761, 0.61],
      [0.45, 0.765, 0.605],
      [0.958, 0.602, 0.495],
      [1.434, 0.536, 0.418],
      [1.61, 0, 0]
    ],
    0.041,
    0.033
  );
  loft(
    body,
    m.robeColor,
    [
      [0.354, 0.74, 0.598],
      [0.382, 0.78, 0.625],
      [0.426, 0.781, 0.624],
      [0.46, 0.75, 0.601]
    ],
    0.015,
    0.033
  );
  const heart = new Shape();
  heart.moveTo(0, -0.166);
  heart.bezierCurveTo(-0.427, 0.118, -0.13, 0.263, 0, 0.111);
  heart.bezierCurveTo(0.13, 0.263, 0.427, 0.118, 0, -0.166);
  const emblem = mesh(
    body,
    new ExtrudeGeometry(heart, { depth: 0.027, bevelThickness: 0.018, bevelSize: 0.016, bevelSegments: 5 }),
    m.heartColor,
    0,
    0.932,
    0.531
  );
  emblem.rotation.x = -0.208;
  const paws = sides.map((s) => {
    ball(body, m.fur, s * 0.35, 0.188, 0.112, 0.257, 0.185, 0.347);
    const arm = group(body, s * 0.496, 1.352, 0);
    arm.rotation.z = s * 0.39;
    loft(arm, m.robeColor, [
      [-0.575, 0, 0],
      [-0.55, 0.235, 0.236],
      [-0.481, 0.262, 0.256],
      [-0.121, 0.208, 0.218],
      [0.044, 0.149, 0.153],
      [0.12, 0, 0]
    ]);
    const paw = group(arm, 0, -0.627, 0.048);
    ball(paw, m.fur, 0, 0, 0, 0.205, 0.211, 0.197);
    for (const i of [-1, 0, 1]) {
      ball(paw, m.fur, i * 0.101, 0.083 - 0.03 * Math.abs(i), 0.082, 0.091, 0.119, 0.106);
    }
    return arm;
  });
  const scarf = group(body, 0, 1.507, 0);
  for (const s of sides) {
    const wrap = mesh(scarf, new TorusGeometry(0.617, 0.207, 24, 72), m.scarfColor);
    wrap.scale.set(1.055, 0.893, 1);
    wrap.rotation.set(Math.PI / 2 + 0.088, s * 0.211, 0);
    wrap.position.y = s * 0.109;
  }
  const clasp = group(scarf, -0.57, 0.013, 0.59);
  clasp.rotation.y = -0.55;
  ball(clasp, m.gold, 0, 0, 0, 0.127, 0.127, 0.064);
  ball(clasp, m.heartColor, 0, 0, 0.041, 0.092, 0.092, 0.038);
  const star = new Shape();
  for (let i = 0; i < 8; i++) {
    const a = (i * Math.PI) / 4;
    const r = i % 2 === 0 ? 0.071 : 0.03;
    if (i === 0) star.moveTo(r, 0);
    else star.lineTo(Math.cos(a) * r, Math.sin(a) * r);
  }
  star.closePath();
  mesh(
    clasp,
    new ExtrudeGeometry(star, { depth: 0.006, bevelSize: 0.003, bevelThickness: 0.004 }),
    m.gold,
    0,
    0,
    0.078
  );
  const tail = group(scarf, -0.613, -0.034, -0.077);
  loft(tail, m.scarfColor, [
    [-1.064, 0, 0, -0.707, -0.21],
    [-0.962, 0.228, 0.078, -0.673, -0.221],
    [-0.837, 0.249, 0.093, -0.648, -0.276],
    [-0.609, 0.206, 0.081, -0.483, -0.315],
    [-0.375, 0.195, 0.09, -0.232, -0.235],
    [-0.084, 0.18, 0.132, -0.068],
    [0.073, 0, 0]
  ]);
  return { paws, tail };
}

export function createBot() {
  const body = new Group();
  const head = group(body, 0, 2.474, 0);
  const m = materials();
  const features = face(head, m);
  ball(head, m.fur, 0, 0, 0, 1.122, 1, 0.902);
  const hairParts = hair(head, m);
  const clothes = outfit(body, m);
  function paint(config: RalseiAppearanceConfig) {
    const shadow = config.furVariant === "shadow";
    m.fur.color.set(shadow ? "#30303e" : "#fff9ef");
    m.ink.color.set(shadow ? "#fff6e8" : "#281f2b");
    m.ink.emissive.set(shadow ? "#fff0de" : "#000000");
    m.ink.emissiveIntensity = 0.72;
    m.blush.emissive.set(shadow ? "#98394e" : "#501222");
    for (const key of ["hatColor", "robeColor", "glassesColor", "heartColor", "scarfColor"] as const) {
      m[key].color.set(config[key]);
    }
  }
  return { body, head, blush: m.blush, ...features, ...hairParts, ...clothes, paint };
}
