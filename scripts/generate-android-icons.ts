import fs from "fs";
import path from "path";
import sharp from "sharp";
import { getOfficialLogoSvg, getOfficialIconSvg } from "./generate-logos";

/**
 * Generates the Android launcher icons from the official Oblivion logo SVGs
 * (see scripts/generate-logos.ts) into android/app/src/main/res/mipmap-*.
 *
 * Outputs per density (mdpi..xxxhdpi):
 *  - ic_launcher.png           legacy square icon: emblem on brand dark background
 *  - ic_launcher_round.png     legacy round icon: same artwork, circular mask
 *  - ic_launcher_foreground.png adaptive foreground (108dp): emblem only, transparent
 *
 * The adaptive background comes from @color/ic_launcher_background (#151B22),
 * already set in res/values/ic_launcher_background.xml.
 *
 * Run with: npx tsx scripts/generate-android-icons.ts
 */

const RES = path.join(process.cwd(), "android", "app", "src", "main", "res");

// [density folder, legacy icon px size]. Adaptive foreground canvas = 108dp => px = legacy * 2.25
const DENSITIES: Array<[string, number]> = [
  ["mdpi", 48],
  ["hdpi", 72],
  ["xhdpi", 96],
  ["xxhdpi", 144],
  ["xxxhdpi", 192],
];

// The emblem artwork inside getOfficialIconSvg() fills ~64% of its 512px canvas.
// Render it at 88% of the adaptive canvas so the mark stays inside the ~66dp
// adaptive safe zone (most launcher masks clip beyond that).
const EMBLEM_CANVAS_RATIO = 0.88;

async function main() {
  const fullIconSvg = getOfficialLogoSvg(512, 512, true, false); // brand bg + emblem, no text
  const emblemSvg = getOfficialIconSvg(); // emblem only, transparent background

  for (const [density, size] of DENSITIES) {
    const dir = path.join(RES, `mipmap-${density}`);
    if (!fs.existsSync(dir)) throw new Error(`missing res folder: ${dir}`);

    // 1) Legacy square launcher icon (pre-API 26): emblem on brand dark background.
    const legacy = await sharp(Buffer.from(fullIconSvg)).resize(size, size).png().toBuffer();
    fs.writeFileSync(path.join(dir, "ic_launcher.png"), legacy);

    // 2) Legacy round launcher icon: same artwork through a circular mask.
    const mask = Buffer.from(
      `<svg width="${size}" height="${size}"><circle cx="${size / 2}" cy="${size / 2}" r="${size / 2}" fill="#ffffff"/></svg>`
    );
    const round = await sharp(legacy)
      .composite([{ input: mask, blend: "dest-in" }])
      .png()
      .toBuffer();
    fs.writeFileSync(path.join(dir, "ic_launcher_round.png"), round);

    // 3) Adaptive icon foreground (API 26+): emblem only, transparent, centered.
    const fgCanvas = Math.round(size * 2.25); // 108dp in this density's pixels
    const emblemPx = Math.round(fgCanvas * EMBLEM_CANVAS_RATIO);
    const emblem = await sharp(Buffer.from(emblemSvg)).resize(emblemPx, emblemPx).png().toBuffer();
    const foreground = await sharp({
      create: { width: fgCanvas, height: fgCanvas, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } },
    })
      .composite([{ input: emblem, gravity: "center" }])
      .png()
      .toBuffer();
    fs.writeFileSync(path.join(dir, "ic_launcher_foreground.png"), foreground);

    console.log(`${density}: ic_launcher=${size}px round=${size}px foreground=${fgCanvas}px`);
  }

  console.log("Android icons generated.");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});