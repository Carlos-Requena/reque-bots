import type { Group } from "three";
import type { ProceduralCharacter } from "../preferences.js";
import { group, loft } from "./shapes.js";
import { sides, type Palette } from "./clay.js";

function fringe(head: Group, m: Palette, id: ProceduralCharacter) {
  function lock(root: number, middle: number, tip: number, end: number, width: number, offset = 0) {
    const strand = loft(head, m.hair, [
      [end, 0, 0, tip],
      [end + 0.074, width * 0.29, 0.051, tip * 0.67 + middle * 0.33],
      [end + 0.29, width * 0.77, 0.109, middle],
      [0.575, width, 0.139, root * 0.5 + middle * 0.5],
      [0.905, width * 0.8, 0.132, root],
      [1.112, 0, 0, root * 0.54]
    ]);
    const p = strand.geometry.getAttribute("position");
    for (let i = 0; i < p.count; i++) {
      const x = p.getX(i),
        y = p.getY(i);
      const shell = Math.sqrt(Math.max(0.02, 1 - (x / 1.196) ** 2 - ((y - 0.104) / 1.135) ** 2));
      const rootInset = Math.max(0, y - 0.72) ** 2 * 1.26;
      p.setZ(i, p.getZ(i) + 1.085 * shell - 0.041 + offset - rootInset);
    }
    strand.geometry.computeVertexNormals();
  }
  if (id === "mio") {
    lock(-0.436, -0.681, -0.709, -0.089, 0.262);
    lock(-0.135, -0.422, -0.525, 0.08, 0.224, 0.018);
    lock(0.074, -0.193, -0.321, 0.077, 0.139, 0.043);
    lock(0.203, 0.051, -0.091, 0.049, 0.051, 0.035);
    lock(0.307, 0.439, 0.501, 0.068, 0.162, 0.024);
    lock(0.446, 0.673, 0.711, -0.15, 0.241);
  } else {
    for (const s of sides) {
      lock(s * 0.455, s * 0.754, s * 0.748, -0.123, 0.219);
      lock(s * 0.322, s * 0.466, s * 0.561, 0.137, 0.167, 0.018);
      lock(s * 0.111, s * 0.253, s * 0.191, 0.071, 0.16, 0.046);
    }
    lock(-0.078, -0.059, 0.063, -0.021, 0.231, 0.067);
  }
}

export function hairstyle(head: Group, m: Palette, id: ProceduralCharacter) {
  const crown = group(head);
  loft(crown, m.hair, [
    [-1, 0, 0, 0, -0.39],
    [-0.88, 0.665, 0.474, 0, -0.346],
    [-0.536, 1.026, 0.689, 0, -0.33],
    [-0.09, 1.164, 0.849, 0, -0.276],
    [0.367, 1.147, 0.992, 0, -0.147],
    [0.766, 0.97, 0.902, 0, -0.066],
    [1.043, 0.644, 0.635, 0, -0.033],
    [1.174, 0.31, 0.327],
    [1.208, 0, 0]
  ]);
  fringe(crown, m, id);
  const tails = sides.map((s) => {
    const long = id === "mio";
    const end = long ? -1.373 : -0.861;
    loft(crown, m.hair, [
      [end, 0, 0, s * 0.724, 0.53],
      [end + 0.124, 0.092, 0.116, s * 0.853, 0.551],
      [-0.595, 0.178, 0.218, s * 0.951, 0.485],
      [-0.038, 0.202, 0.281, s * 0.982, 0.417],
      [0.476, 0.212, 0.352, s * 0.855, 0.341],
      [0.853, 0.197, 0.245, s * 0.573, 0.276],
      [1.103, 0, 0, s * 0.315, 0.141]
    ]);
    loft(crown, m.hair, [
      [-0.74, 0, 0, s * 1.107, 0.145],
      [-0.463, 0.127, 0.188, s * 1.067, 0.079],
      [-0.026, 0.146, 0.339, s * 1.019, 0.063],
      [0.428, 0.167, 0.328, s * 0.938, 0.015],
      [0.944, 0, 0, s * 0.621, 0.083]
    ]);
    const pivot = group(crown, s * 1.019, 0.396, -0.203);
    const tail = group(pivot);
    tail.scale.x = s;
    if (id === "megumin") {
      loft(tail, m.hair, [
        [-1.829, 0, 0, -0.273, 0.426],
        [-1.608, 0.124, 0.116, -0.127, 0.356],
        [-1.264, 0.142, 0.144, -0.264, 0.312],
        [-0.979, 0.147, 0.179, -0.256, 0.11],
        [-0.536, 0, 0, -0.153, 0.097]
      ]);
    }
    return pivot;
  });
  if (id === "mio") {
    loft(
      crown,
      m.hair,
      [
        [-2.069, 0, 0, 0, -0.602],
        [-1.967, 0.74, 0.212, 0, -0.622],
        [-1.657, 1.032, 0.311, 0, -0.616],
        [-0.874, 1.056, 0.488, 0, -0.567],
        [-0.15, 1.102, 0.584, 0, -0.516],
        [0.591, 0.9, 0.51, 0, -0.387],
        [1.019, 0, 0]
      ],
      0.04,
      0.036
    );
    for (const n of [-2, -1, 0, 1, 2]) {
      loft(crown, m.hair, [
        [-2.09 + 0.042 * n, 0, 0, 0.524 * n, -0.683 + 0.047 * n * n],
        [-1.818, 0.235, 0.114, 0.436 * n, -0.831 + 0.068 * n * n],
        [-1.147, 0.246, 0.136, 0.425 * n, -0.916 + 0.075 * n * n],
        [-0.396, 0.246, 0.152, 0.392 * n, -0.976 + 0.077 * n * n],
        [0.569, 0, 0, 0.302 * n, -0.734]
      ]);
    }
    for (const s of sides)
      loft(crown, m.hair, [
        [-1.993, 0, 0, s * 0.957, -0.085],
        [-1.756, 0.127, 0.118, s * 1.105, -0.161],
        [-1.177, 0.152, 0.227, s * 1.038, -0.197],
        [-0.489, 0.154, 0.264, s * 0.987, -0.215],
        [0.277, 0, 0, s * 0.903, -0.233]
      ]);
  }
  return tails;
}
