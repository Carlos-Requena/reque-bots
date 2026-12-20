import { SaxesParser } from "saxes";

const elements = new Set([
  "svg", "g", "path", "circle", "ellipse", "rect", "line", "polyline", "polygon", "text", "tspan",
  "title", "desc", "defs", "marker", "clipPath", "mask", "linearGradient", "radialGradient", "stop",
  "pattern", "symbol", "use", "textPath", "a"
]);

const attributes = new Set((
  "id class role aria-label aria-roledescription aria-labelledby aria-describedby viewBox preserveAspectRatio " +
  "x y dx dy cx cy r rx ry x1 x2 y1 y2 width height d points transform fill fill-rule fill-opacity " +
  "stroke stroke-width stroke-linecap stroke-linejoin stroke-dasharray stroke-dashoffset stroke-opacity " +
  "opacity font-family font-size font-weight font-style text-anchor dominant-baseline alignment-baseline " +
  "letter-spacing text-decoration textLength lengthAdjust marker-start marker-mid marker-end refX refY " +
  "markerWidth markerHeight markerUnits orient offset stop-color stop-opacity gradientUnits gradientTransform " +
  "clip-path clip-rule mask patternUnits patternTransform color vector-effect paint-order"
).split(" "));

function escapeXml(value: string) {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
}

function safeAttribute(name: string, value: string) {
  if (name === "href" || name === "xlink:href") return /^#[\w.-]+$/.test(value);
  if (/\\|\/\*|@|(?:url|expression|image-set)\s*\(|(?:script|file|https?|data):|\/\//i.test(value))
    return /^url\(#[\w.-]+\)$/.test(value) && attributes.has(name);
  return attributes.has(name);
}

export function sanitizeMermaidSvg(rawSvg: string): string {
  const parser = new SaxesParser();
  const output: string[] = [];
  let skipped = 0;
  parser.on("opentag", ({ name, attributes }) => {
    if (skipped || !elements.has(name) || (!output.length && name !== "svg")) {
      skipped++;
      return;
    }
    const tag = name === "a" ? "g" : name;
    output.push("<" + tag);
    if (output.length === 1) output.push(' xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink"');
    for (const [key, value] of Object.entries(attributes)) {
      if (name === "a" && key.endsWith("href")) continue;
      if (safeAttribute(key, value)) output.push(" " + key + '="' + escapeXml(value) + '"');
    }
    output.push(">");
  });
  parser.on("closetag", ({ name }) => {
    if (skipped) skipped--;
    else output.push("</" + (name === "a" ? "g" : name) + ">");
  });
  const text = (value: string) => {
    if (!skipped && output.length) output.push(escapeXml(value));
  };
  parser.on("text", text);
  parser.on("cdata", text);
  try {
    parser.write(rawSvg).close();
    return output.join("");
  } catch {
    return "";
  }
}
