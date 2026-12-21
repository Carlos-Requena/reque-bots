const PAGE_WIDTH = 595.28;
const PAGE_HEIGHT = 841.89;
const MARGIN = 56;
const TEXT_WIDTH = PAGE_WIDTH - MARGIN * 2;
const BODY = { font: "F1", size: 10.5, leading: 15 } as const;
const TITLE = { font: "F2", size: 17, leading: 23 } as const;
const TITLE_GAP = 10;
const TAB = "    ";
const WIDEST_GLYPH = 1000;
const BOLD_WIDENING = 1.15;

const HELVETICA_WIDTHS = [
  278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556, 556,
  556, 556, 556, 556, 556, 556, 278, 278, 584, 584, 584, 556, 1015, 667, 667, 722, 722, 667, 611, 778,
  722, 278, 500, 667, 556, 833, 722, 778, 667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 278,
  278, 278, 469, 556, 333, 556, 556, 500, 556, 556, 278, 556, 556, 222, 222, 500, 222, 833, 556, 556,
  556, 556, 333, 500, 278, 556, 500, 722, 500, 500, 500, 334, 260, 334, 584
] as const;

const TYPOGRAPHIC: Readonly<Record<string, string>> = {
  "‘": "'",
  "’": "'",
  "‚": "'",
  "‹": "<",
  "›": ">",
  "“": '"',
  "”": '"',
  "„": '"',
  "‐": "-",
  "‑": "-",
  "‒": "-",
  "–": "-",
  "—": "-",
  "―": "-",
  "−": "-",
  "•": "-",
  "→": "->",
  "←": "<-",
  "€": "EUR",
  "œ": "oe",
  "Œ": "OE"
};

interface TextStyle {
  readonly font: string;
  readonly size: number;
  readonly leading: number;
}

interface PositionedLine {
  readonly style: TextStyle;
  readonly y: number;
  readonly text: string;
}

function isPrintableLatin1(char: string): boolean {
  const code = char.charCodeAt(0);
  return (
    char.length === 1 &&
    ((code >= 0x20 && code <= 0x7e) || (code >= 0xa1 && code <= 0xff && code !== 0xad))
  );
}

function toLatin1Char(char: string): string {
  if (char === "\n" || isPrintableLatin1(char)) {
    return char;
  }
  const replacement = TYPOGRAPHIC[char];
  if (replacement !== undefined) {
    return replacement;
  }
  if (char === "\t") {
    return TAB;
  }
  if (/^\p{Zs}$/u.test(char)) {
    return " ";
  }
  if (/^[\p{C}\p{M}]$/u.test(char)) {
    return "";
  }
  const plain = Array.from(char.normalize("NFKD")).filter(isPrintableLatin1).join("");
  return plain.length === 0 ? "?" : plain;
}

/**
 * Reduces text to what the standard PDF fonts can show: printable Latin-1 and line feeds. Typographic
 * characters become ASCII, controls disappear, and anything else becomes `?`.
 */
export function toPdfText(text: string): string {
  return Array.from(text.replace(/\r\n?|[\v\f\u0085\u2028\u2029]/g, "\n").normalize("NFC"))
    .map(toLatin1Char)
    .join("");
}

function glyphWidth(char: string): number {
  const width = HELVETICA_WIDTHS[char.charCodeAt(0) - 0x20];
  if (width !== undefined) {
    return width;
  }
  const [base = ""] = char.normalize("NFD");
  return base === char
    ? WIDEST_GLYPH
    : (HELVETICA_WIDTHS[base.charCodeAt(0) - 0x20] ?? WIDEST_GLYPH);
}

function measure(text: string): number {
  let width = 0;
  for (const char of text) {
    width += glyphWidth(char);
  }
  return width;
}

function wrapLine(line: string, maxWidth: number): readonly string[] {
  const lines: string[] = [];
  let current = "";
  let currentWidth = 0;
  const flush = (): void => {
    lines.push(current.trimEnd());
    current = "";
    currentWidth = 0;
  };
  for (const token of line.match(/ +|[^ ]+/g) ?? []) {
    const width = measure(token);
    if (currentWidth + width <= maxWidth) {
      current += token;
      currentWidth += width;
      continue;
    }
    if (current.trim().length > 0) {
      flush();
    }
    if (token.startsWith(" ")) {
      continue;
    }
    for (const char of token) {
      const charWidth = glyphWidth(char);
      if (currentWidth + charWidth > maxWidth) {
        flush();
      }
      current += char;
      currentWidth += charWidth;
    }
  }
  flush();
  return lines;
}

function wrapText(text: string, { size }: TextStyle, widening = 1): readonly string[] {
  const maxWidth = (TEXT_WIDTH / size) * (1000 / widening);
  return text.split("\n").flatMap((line) => wrapLine(line, maxWidth));
}

function layOut(title: string, content: string): readonly (readonly PositionedLine[])[] {
  const pages: PositionedLine[][] = [[]];
  let y = PAGE_HEIGHT - MARGIN;
  const place = (text: string, style: TextStyle): void => {
    if (y - style.leading < MARGIN) {
      pages.push([]);
      y = PAGE_HEIGHT - MARGIN;
    }
    y -= style.leading;
    if (text.length > 0) {
      pages.at(-1)?.push({ style, y, text });
    }
  };
  for (const line of wrapText(title, TITLE, BOLD_WIDENING)) {
    place(line, TITLE);
  }
  y -= TITLE_GAP;
  for (const line of wrapText(content, BODY)) {
    place(line, BODY);
  }
  return pages;
}

function toPdfString(text: string): string {
  const escaped = Array.from(text)
    .map((char) => {
      const code = char.charCodeAt(0);
      return code < 0x20 || code > 0x7e || "()\\/".includes(char)
        ? `\\${code.toString(8).padStart(3, "0")}`
        : char;
    })
    .join("");
  return `(${escaped})`;
}

function drawPage(lines: readonly PositionedLine[]): string {
  const operators = lines.map(
    ({ style, y, text }) =>
      `/${style.font} ${style.size} Tf 1 0 0 1 ${MARGIN} ${y.toFixed(2)} Tm ${toPdfString(text)} Tj`
  );
  return ["BT", ...operators, "ET"].join("\n");
}

function serialize(objects: readonly string[]): Uint8Array {
  const parts = ["%PDF-1.4\n"];
  const offsets: number[] = [];
  let length = parts[0]?.length ?? 0;
  const append = (part: string): void => {
    parts.push(part);
    length += part.length;
  };
  objects.forEach((body, index) => {
    offsets.push(length);
    append(`${index + 1} 0 obj\n${body}\nendobj\n`);
  });
  const startOfXref = length;
  append(`xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`);
  for (const offset of offsets) {
    append(`${String(offset).padStart(10, "0")} 00000 n \n`);
  }
  append(`trailer\n<< /Size ${objects.length + 1} /Root 1 0 R /Info 5 0 R >>\n`);
  append(`startxref\n${startOfXref}\n%%EOF\n`);
  return new Uint8Array(Buffer.from(parts.join(""), "latin1"));
}

/**
 * Lays out plain text as an A4 PDF 1.4 document with the standard Helvetica fonts. The same input
 * always gives the same bytes. The document is inert: it holds no scripts, actions, links, forms, or
 * embedded files, and every character of the input that could look like PDF syntax is escaped.
 */
export function renderPdf(title: string, content: string): Uint8Array {
  const safeTitle = toPdfText(title).replaceAll("\n", " ");
  const pages = layOut(safeTitle, toPdfText(content)).map(drawPage);
  const firstPageId = 6;
  const kids = pages.map((_page, index) => `${firstPageId + index * 2} 0 R`).join(" ");
  const font = (name: string): string =>
    `<< /Type /Font /Subtype /Type1 /BaseFont /${name} /Encoding /WinAnsiEncoding >>`;
  return serialize([
    "<< /Type /Catalog /Pages 2 0 R >>",
    `<< /Type /Pages /Kids [${kids}] /Count ${pages.length} >>`,
    font("Helvetica"),
    font("Helvetica-Bold"),
    `<< /Title ${toPdfString(safeTitle)} >>`,
    ...pages.flatMap((stream, index) => [
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PAGE_WIDTH} ${PAGE_HEIGHT}] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ${firstPageId + index * 2 + 1} 0 R >>`,
      `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`
    ])
  ]);
}
