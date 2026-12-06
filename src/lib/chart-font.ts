import { readFile } from "node:fs/promises";
import path from "node:path";
import opentype, { type Font } from "opentype.js";

let fontPromise: Promise<Font> | undefined;

function chartFont() {
  return fontPromise ??= readFile(path.join(process.cwd(), "src/assets/fonts/Geist-Regular.ttf"))
    .then(bytes => opentype.parse(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)));
}

/** Handles the simple text elements emitted by buildCostLineChartSvg, not arbitrary SVG. */
export async function outlineChartText(svg: string): Promise<string> {
  const font = await chartFont();
  return svg.replace(/<text\b([^>]*)>([^<]*)<\/text>/g, (_, attributes: string, text: string) => {
    const attribute = (name: string) => attributes.match(new RegExp(`(?:^|\\s)${name}="([^"]*)"`))?.[1];
    const x = Number(attribute("x")), y = Number(attribute("y"));
    const size = Number(attribute("font-size"));
    if (![x, y, size].every(Number.isFinite) || size <= 0) throw new Error("Invalid chart text position");
    // Fail into the existing chart-unavailable fallback instead of sending missing-glyph boxes.
    if ([...text].some(character => font.charToGlyphIndex(character) === 0)) throw new Error("Unsupported chart label character");
    const anchor = attribute("text-anchor");
    const advance = font.getAdvanceWidth(text, size);
    const start = x - (anchor === "end" ? advance : anchor === "middle" ? advance / 2 : 0);
    // The numeric argument preserves SVG's downward Y axis (no font-coordinate flip).
    const outline = font.getPath(text, start, y, size).toPathData(2);
    return `<path d="${outline}" fill="${attribute("fill") ?? "#64748b"}"/>`;
  });
}
