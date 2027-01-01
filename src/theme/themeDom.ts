import type { Theme } from "./themes.ts";

/** Keeps the mobile browser UI color in step with the active theme's background. */
function syncBrowserChromeColor(): void {
  const meta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');

  if (meta === null) return;

  // Read the resolved theme variable so the color stays sourced from index.css.
  const background = getComputedStyle(document.documentElement).getPropertyValue("--clr-bg").trim();

  if (background === "") return;

  meta.content = background;
}

/** Applies the active theme variables and browser chrome color to the document. */
export function applyThemeToDocument(theme: Theme): void {
  const root = document.documentElement;

  if (theme === "cyberpunk") {
    root.removeAttribute("data-theme");
  } else {
    root.setAttribute("data-theme", theme);
  }

  syncBrowserChromeColor();
}
