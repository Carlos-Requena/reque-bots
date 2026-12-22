import { describe, expect, it } from "vitest";
import { sanitizeMermaidSvg } from "./mermaidSanitize.js";

describe("SVG export and display", () => {
  it("keeps diagram geometry and text but strips active elements and attributes", () => {
    const clean = sanitizeMermaidSvg(`<svg onload="bad()" viewBox="0 0 10 10">
      <script>bad()</script><foreignObject><text>bad</text></foreignObject>
      <iframe/><object/><embed/><link/><meta/><style>@import 'bad';</style>
      <g id="group" oNcLiCk="bad()"><path d="M0 0L1 1" marker-end="url(#tip)"/>
      <text>A &amp; B</text><a href="#local" target="_blank"><text>Nombre</text></a></g></svg>`);
    expect(clean).toContain('<g id="group"><path d="M0 0L1 1" marker-end="url(#tip)">');
    expect(clean).toContain("<text>A &amp; B</text>");
    expect(clean).toContain("<text>Nombre</text>");
    expect(clean).not.toMatch(/bad|script|foreignObject|iframe|object|embed|<link|meta|style|onload|onclick|target|href/i);
  });
  it.each(["java&#x73;cript:", "vbscript:", "data:", "file:", "http:", "https:", "//", "relative.png"])(
    "drops non-local resource references (%s)", (url) => {
      const svg = sanitizeMermaidSvg(`<svg><use href="${url}bad"/><use xlink:href="${url}bad"/>
        <a xlink:href="${url}bad"><text>Safe</text></a><path fill="url(${url}bad)"/></svg>`);
      expect(svg).toContain("Safe");
      expect(svg).not.toMatch(/href|bad|target/);
    }
  );
  it("fails closed on broken XML and retains escaped markup as text", () => {
    expect(sanitizeMermaidSvg("<svg><g></svg>")).toBe("");
    expect(sanitizeMermaidSvg("<html><svg/></html>")).toBe("");
    expect(sanitizeMermaidSvg("<svg><text><![CDATA[<script>]]></text></svg>")).toContain("&lt;script&gt;");
  });
});
