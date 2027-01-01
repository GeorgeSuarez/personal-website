export const THEMES = [
  { id: "cyberpunk", label: "Cyberpunk" },
  { id: "forge", label: "Forge" },
  { id: "guild", label: "Guild Hall" },
  { id: "achievement", label: "Achievement" },
  { id: "ledger", label: "Ledger" },
  { id: "merch", label: "Merch" },
  { id: "tokyo-storm", label: "Tokyo Night Storm" },
] as const;

export type Theme = (typeof THEMES)[number]["id"];

export const DEFAULT_THEME: Theme = "achievement";

export const STORAGE_KEY = "portfolio-theme";

export function isTheme(value: string): value is Theme {
  return THEMES.some((t) => t.id === value);
}
