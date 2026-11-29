// App icons for the web app manifest (hugo/static/manifest.webmanifest) and
// the iPhone home screen: the open book from the share cards (og-cards.ts)
// on the cards' paper colour, written to hugo/static/images/app/. Cloudflare's
// build runs Hugo only, so the files are committed. Run after changing the
// design:
//
//   cd tools/og-cards && bun install && bun app-icons.ts
//
//   icon.svg           any size: the browser tab icon
//   icon-192.png       manifest, "any"
//   icon-512.png       manifest, "any"
//   maskable-512.png   manifest, "maskable": the book kept inside the middle
//                      80% circle, as Android may crop to any shape
//   apple-touch-icon.png  180x180, iPhone and iPad home screen

import { Resvg } from "@resvg/resvg-js";
import { mkdirSync, writeFileSync } from "fs";
import { join } from "path";

const outDir = join(import.meta.dir, "../../hugo/static/images/app");
const teal = "#00796b", dark = "#004d40", paper = "#f7f3ea";

// The book of og-cards.ts: 300 wide, from y 22 to 310
const book = `
  <path d="M150 60 C110 30 50 22 0 30 L0 280 C50 272 110 280 150 310 Z" fill="${teal}"/>
  <path d="M150 60 C190 30 250 22 300 30 L300 280 C250 272 190 280 150 310 Z" fill="${dark}"/>
  <g stroke="${paper}" stroke-width="7" stroke-linecap="round" fill="none" opacity="0.85">
    ${[80, 115, 150, 185, 220].map((y) => `<path d="M30 ${y} C70 ${y - 8} 105 ${y - 4} 128 ${y + 10}"/><path d="M270 ${y} C230 ${y - 8} 195 ${y - 4} 172 ${y + 10}"/>`).join("")}
  </g>
  <path d="M150 60 L150 310" stroke="${paper}" stroke-width="6"/>`;

// The book centred on a square of paper, `share` of its width wide
function icon(share: number, rounded = false): string {
  const size = 512;
  const scale = (size * share) / 300;
  const x = (size - 300 * scale) / 2;
  const y = (size - 288 * scale) / 2 - 22 * scale;
  const background = rounded
    ? `<rect width="${size}" height="${size}" rx="96" fill="${paper}"/>`
    : `<rect width="${size}" height="${size}" fill="${paper}"/>`;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}">${background}<g transform="translate(${x.toFixed(1)} ${y.toFixed(1)}) scale(${scale.toFixed(4)})">${book}</g></svg>`;
}

const png = (svg: string, width: number): Buffer =>
  new Resvg(svg, { fitTo: { mode: "width", value: width } }).render().asPng();

mkdirSync(outDir, { recursive: true });
const full = icon(0.72);
writeFileSync(join(outDir, "icon.svg"), icon(0.8, true));
writeFileSync(join(outDir, "icon-192.png"), png(full, 192));
writeFileSync(join(outDir, "icon-512.png"), png(full, 512));
writeFileSync(join(outDir, "maskable-512.png"), png(icon(0.56), 512));
writeFileSync(join(outDir, "apple-touch-icon.png"), png(full, 180));
console.log(`App icons written to ${outDir}`);
