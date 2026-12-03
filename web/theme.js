// ---------- Material 3 color schemes ----------
// Neutrals are shared across schemes (as in real M3, seed color mostly
// affects primary/secondary tones, not the neutral surfaces).

const NEUTRALS = {
  light: {
    surface: "#ffffff", onSurface: "#202020",
    surfaceVariant: "#f5f5f5", onSurfaceVariant: "#666666",
    outline: "#e0e0e0", outlineVariant: "#e0e0e0", background: "#ffffff", onBackground: "#202020",
    surfaceContainerLowest: "#ffffff", surfaceContainerLow: "#fafafa",
    surfaceContainer: "#f5f5f5", surfaceContainerHigh: "#f0f0f0",
    surfaceContainerHighest: "#e8e8e8",
    error: "#BA1A1A", onError: "#FFFFFF",
  },
  dark: {
    surface: "#1e1e1e", onSurface: "#ffffff",
    surfaceVariant: "#333333", onSurfaceVariant: "#a6a6a6",
    outline: "#363636", outlineVariant: "#363636", background: "#1e1e1e", onBackground: "#ffffff",
    surfaceContainerLowest: "#181818", surfaceContainerLow: "#232323",
    surfaceContainer: "#262626", surfaceContainerHigh: "#2e2e2e",
    surfaceContainerHighest: "#363636",
    error: "#ff8c82", onError: "#690005",
  },
};

function mixHex(hex, target, weight) {
  const parse = (value) => {
    const raw = String(value).replace("#", "");
    const full = raw.length === 3 ? raw.split("").map(c => c + c).join("") : raw;
    const n = parseInt(full, 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  };
  const from = parse(hex);
  const to = parse(target);
  const t = Math.max(0, Math.min(1, weight));
  return "#" + from
    .map((channel, i) => Math.round(channel + (to[i] - channel) * t).toString(16).padStart(2, "0"))
    .join("");
}

const SCHEMES = {
  mizuki: {
    label: "Mizuki Pink", swatch: "#ddaacc",
    light: {
      primary: "#8a3b60", onPrimary: "#ffffff",
      primaryContainer: "#ddaacc", onPrimaryContainer: "#351021",
      secondary: "#74515f", onSecondary: "#ffffff",
      secondaryContainer: "#f2dde7", onSecondaryContainer: "#2e1520",
      tertiary: "#7e4c55", onTertiary: "#ffffff",
      tertiaryContainer: "#ffd9e0", onTertiaryContainer: "#3b151c",
      error: "#b3261e", onError: "#ffffff",
      background: "#fff7fb", onBackground: "#24131d",
      surface: "#fff7fb", onSurface: "#24131d",
      surfaceVariant: "#f0d7e3", onSurfaceVariant: "#5f4352",
      outline: "#6f5262", outlineVariant: "#dcc0ce",
      surfaceContainerLowest: "#ffffff", surfaceContainerLow: "#fdf1f6",
      surfaceContainer: "#f9e9f1", surfaceContainerHigh: "#f4dfe9",
      surfaceContainerHighest: "#eed5e1",
    },
    dark: {
      primary: "#ddaacc", onPrimary: "#35111f",
      primaryContainer: "#713b58", onPrimaryContainer: "#ffd9e7",
      secondary: "#e3bdcc", onSecondary: "#3e2030",
      secondaryContainer: "#563342", onSecondaryContainer: "#ffd9e7",
      tertiary: "#e6bfc6", onTertiary: "#3b1d23",
      tertiaryContainer: "#59343a", onTertiaryContainer: "#ffd9df",
      error: "#ffb4ab", onError: "#690005",
      background: "#171015", onBackground: "#f7e7ef",
      surface: "#171015", onSurface: "#f7e7ef",
      surfaceVariant: "#4e3642", onSurfaceVariant: "#d9bdcb",
      outline: "#b69aa7", outlineVariant: "#5a3f4b",
      surfaceContainerLowest: "#120b10", surfaceContainerLow: "#1f151b",
      surfaceContainer: "#231820", surfaceContainerHigh: "#2d2028",
      surfaceContainerHighest: "#392a33",
    },
  },
  red: { label: "Todoist Red", swatch: "#dc4c3e",
    light: { primary: "#dc4c3e", onPrimary: "#ffffff", primaryContainer: "#ffdad4", onPrimaryContainer: "#410e0b", secondaryContainer: "#fbebe9", onSecondaryContainer: "#dc4c3e" },
    dark:  { primary: "#dc4c3e", onPrimary: "#ffffff", primaryContainer: "#382323", onPrimaryContainer: "#ffdad4", secondaryContainer: "#352424", onSecondaryContainer: "#dc4c3e" } },
  purple: { label: "Purple", swatch: "#6750A4",
    light: { primary: "#6750A4", onPrimary: "#FFFFFF", primaryContainer: "#EADDFF", onPrimaryContainer: "#21005D", secondaryContainer: "#E8DEF8", onSecondaryContainer: "#1D192B" },
    dark:  { primary: "#D0BCFF", onPrimary: "#381E72", primaryContainer: "#4F378B", onPrimaryContainer: "#EADDFF", secondaryContainer: "#4A4458", onSecondaryContainer: "#E8DEF8" } },
  blue: { label: "Blue", swatch: "#415F91",
    light: { primary: "#415F91", onPrimary: "#FFFFFF", primaryContainer: "#D6E3FF", onPrimaryContainer: "#001B3E", secondaryContainer: "#DBE3F9", onSecondaryContainer: "#131C2B" },
    dark:  { primary: "#AAC7FF", onPrimary: "#0A305F", primaryContainer: "#284777", onPrimaryContainer: "#D6E3FF", secondaryContainer: "#3B4858", onSecondaryContainer: "#D7E3F8" } },
  green: { label: "Green", swatch: "#3B6939",
    light: { primary: "#3B6939", onPrimary: "#FFFFFF", primaryContainer: "#BCF0B4", onPrimaryContainer: "#002204", secondaryContainer: "#D7E8D0", onSecondaryContainer: "#101F10" },
    dark:  { primary: "#A1D399", onPrimary: "#0A390E", primaryContainer: "#235023", onPrimaryContainer: "#BCF0B4", secondaryContainer: "#3B4A3C", onSecondaryContainer: "#D7E8D0" } },
  orange: { label: "Orange", swatch: "#8B5000",
    light: { primary: "#8B5000", onPrimary: "#FFFFFF", primaryContainer: "#FFDDB1", onPrimaryContainer: "#2B1700", secondaryContainer: "#F6DEC9", onSecondaryContainer: "#251A0A" },
    dark:  { primary: "#FFB868", onPrimary: "#4A2800", primaryContainer: "#6A3C00", onPrimaryContainer: "#FFDDB1", secondaryContainer: "#55432D", onSecondaryContainer: "#F6DEC9" } },
  teal: { label: "Teal", swatch: "#006A68",
    light: { primary: "#006A68", onPrimary: "#FFFFFF", primaryContainer: "#9CF1EC", onPrimaryContainer: "#00201F", secondaryContainer: "#CCE8E6", onSecondaryContainer: "#051F1E" },
    dark:  { primary: "#80D5D1", onPrimary: "#003736", primaryContainer: "#004F4E", onPrimaryContainer: "#9CF1EC", secondaryContainer: "#334B4A", onSecondaryContainer: "#CCE8E6" } },
  pink: { label: "Pink", swatch: "#984061",
    light: { primary: "#984061", onPrimary: "#FFFFFF", primaryContainer: "#FFD9E3", onPrimaryContainer: "#3E001D", secondaryContainer: "#F6DCE3", onSecondaryContainer: "#2A1520" },
    dark:  { primary: "#FFB0C8", onPrimary: "#5E1133", primaryContainer: "#7A2949", onPrimaryContainer: "#FFD9E3", secondaryContainer: "#533541", onSecondaryContainer: "#F6DCE3" } },
};

const ThemeManager = {
  STORAGE_KEY: "tasks_theme_prefs",

  REVISION_KEY: "tasks_theme_revision",
  REVISION: 2,

  getPrefs() {
    const defaults = { mode: "dark", scheme: "mizuki" };
    try {
      const saved = JSON.parse(localStorage.getItem(this.STORAGE_KEY));
      return { ...defaults, ...(saved && typeof saved === "object" ? saved : {}) };
    } catch (e) {
      return defaults;
    }
  },

  savePrefs(prefs) {
    localStorage.setItem(this.STORAGE_KEY, JSON.stringify(prefs));
  },

  resolvedMode(mode) {
    if (mode === "system") {
      return window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
    }
    return mode;
  },

  apply(prefs) {
    const mode = this.resolvedMode(prefs.mode) === "light" ? "light" : "dark";
    const schemeKey = SCHEMES[prefs.scheme] ? prefs.scheme : "mizuki";
    const scheme = SCHEMES[schemeKey];
    const tokens = { ...NEUTRALS[mode], ...scheme[mode] };
    const root = document.documentElement;
    Object.entries(tokens).forEach(([key, value]) => {
      const cssVar = "--md-" + key.replace(/([A-Z])/g, "-$1").toLowerCase();
      root.style.setProperty(cssVar, value);
    });
    const primary = tokens.primary || "#ddaacc";
    root.style.setProperty(
      "--md-primary-hover",
      tokens.primaryHover || mixHex(primary, "#000000", mode === "dark" ? 0.12 : 0.16)
    );
    root.setAttribute("data-mode", mode);
    root.setAttribute("data-scheme", schemeKey);
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute("content", tokens.primary);
  },

  init() {
    const prefs = this.getPrefs();
    let revision = 0;
    try {
      revision = parseInt(localStorage.getItem(this.REVISION_KEY) || "0", 10) || 0;
    } catch (e) {}
    if (revision < this.REVISION) {
      prefs.scheme = "mizuki";
      try {
        this.savePrefs(prefs);
        localStorage.setItem(this.REVISION_KEY, String(this.REVISION));
      } catch (e) {}
    }
    this.apply(prefs);
    window.matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => {
      if (this.getPrefs().mode === "system") this.apply(this.getPrefs());
    });
    return prefs;
  },

  setMode(mode) {
    const prefs = this.getPrefs();
    prefs.mode = mode;
    this.savePrefs(prefs);
    this.apply(prefs);
  },

  setScheme(scheme) {
    const prefs = this.getPrefs();
    prefs.scheme = scheme;
    this.savePrefs(prefs);
    this.apply(prefs);
  },
};

ThemeManager.init();
