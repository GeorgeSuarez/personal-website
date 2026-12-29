export const THEMES = [
  { id: "cyberpunk", label: "Cyberpunk", accent: "#00f0ff" },
  { id: "forge", label: "Forge", accent: "#c85a17" },
  { id: "guild", label: "Guild Hall", accent: "#c9a84c" },
  { id: "achievement", label: "Achievement", accent: "#4a9eff" },
  { id: "ledger", label: "Ledger", accent: "#059669" },
  { id: "merch", label: "Merch", accent: "#ff6b35" },
  { id: "tokyo-storm", label: "Tokyo Night Storm", accent: "#7aa2f7" },
] as const;

export type Theme = (typeof THEMES)[number]["id"];

export const DEFAULT_THEME: Theme = "achievement";

export const STORAGE_KEY = "portfolio-theme";

export function isTheme(value: string): value is Theme {
  return THEMES.some((t) => t.id === value);
}
