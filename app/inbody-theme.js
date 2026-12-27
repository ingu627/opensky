// Corporate visual theme overrides for the InBody AI edition (Pantone 7427C).
// Applied dynamically only when corporate mode is active, preserving upstream
// Opensky tokens and WCAG contrast ratios over both light and dark desktops.
const INBODY_BRAND = "InBody AI";

const INBODY_THEME = {
  "--color-text": "#ffffff",
  "--color-text-2": "#f8dde3d9",
  "--color-text-3": "#eec4ceb8",
  "--color-on-light": "#2d0712",
  "--color-on-light-2": "#662637",
  "--color-surface-top": "#3a111ff7",
  "--color-surface-bottom": "#1e0710fa",
  "--color-surface-solid": "#2c0c18",
  "--color-well": "#12030999",
  "--color-accent": "#971b2f",
  "--color-sky": "#c92b47",
  "--color-ice": "#ff9eb0",
  "--color-indigo": "#5e0b1a",
  "--color-glow": "#f0678280",
  "--color-key-face": "#fcecef",
  "--color-key-side": "#c798a4",
  "--color-daylight": "#fdf0f2",
};

function applyInBodyTheme(
  doc = typeof document !== "undefined" ? document : null,
) {
  const root = doc?.documentElement;
  if (!root?.style?.setProperty) return;
  for (const [name, value] of Object.entries(INBODY_THEME))
    root.style.setProperty(name, value);
}

if (typeof module !== "undefined")
  module.exports = { INBODY_BRAND, INBODY_THEME, applyInBodyTheme };
