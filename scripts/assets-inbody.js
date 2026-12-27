// Renders InBody corporate raster assets (macOS/Windows icons, tray icon,
// Windows multi-size .ico, and Retina macOS DMG backdrop) from their SVGs.
const fs = require("node:fs");
const path = require("node:path");
const { Resvg } = require("@resvg/resvg-js");

const root = path.join(__dirname, "..");

function renderPng(source, width) {
  const svg = new Resvg(fs.readFileSync(path.join(root, source)), {
    fitTo: { mode: "width", value: width },
    font: {
      loadSystemFonts: true,
      defaultFontFamily: "Apple SD Gothic Neo",
    },
  });
  return svg.render().asPng();
}

// Pack PNG frames (Vista+ standard) into a single Windows .ico file.
function encodeIco(frames) {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0); // reserved
  header.writeUInt16LE(1, 2); // icon type
  header.writeUInt16LE(frames.length, 4);

  const directory = Buffer.alloc(frames.length * 16);
  let offset = header.length + directory.length;
  for (let i = 0; i < frames.length; i++) {
    const { size, png } = frames[i];
    const base = i * 16;
    directory[base] = size >= 256 ? 0 : size;
    directory[base + 1] = size >= 256 ? 0 : size;
    directory[base + 2] = 0; // palette colors
    directory[base + 3] = 0; // reserved
    directory.writeUInt16LE(1, base + 4); // color planes
    directory.writeUInt16LE(32, base + 6); // bits per pixel
    directory.writeUInt32LE(png.length, base + 8);
    directory.writeUInt32LE(offset, base + 12);
    offset += png.length;
  }
  return Buffer.concat([header, directory, ...frames.map((f) => f.png)]);
}

function buildInbodyAssets() {
  const outputs = [
    ["assets/inbody/tray.svg", "assets/inbody/tray.png", 36],
    ["assets/inbody/icon.svg", "assets/inbody/icon.png", 1024],
    [
      "packaging/inbody/dmg-background.svg",
      "packaging/inbody/dmg-background.png",
      540,
    ],
    [
      "packaging/inbody/dmg-background.svg",
      "packaging/inbody/dmg-background@2x.png",
      1080,
    ],
  ];
  for (const [source, target, width] of outputs) {
    fs.writeFileSync(path.join(root, target), renderPng(source, width));
  }

  // Use the bold text-free mark for tiny Windows Explorer/tray sizes (16/24px)
  // and the full InBody wordmark icon from 32px up to 256px.
  const icoFrames = [
    { size: 16, source: "assets/inbody/tray.svg" },
    { size: 24, source: "assets/inbody/tray.svg" },
    { size: 32, source: "assets/inbody/icon.svg" },
    { size: 48, source: "assets/inbody/icon.svg" },
    { size: 64, source: "assets/inbody/icon.svg" },
    { size: 128, source: "assets/inbody/icon.svg" },
    { size: 256, source: "assets/inbody/icon.svg" },
  ].map(({ size, source }) => ({ size, png: renderPng(source, size) }));
  fs.writeFileSync(
    path.join(root, "packaging/inbody/icon.ico"),
    encodeIco(icoFrames),
  );
}

module.exports = { buildInbodyAssets, encodeIco };

if (require.main === module) {
  buildInbodyAssets();
  console.log("Generated InBody corporate brand assets.");
}
