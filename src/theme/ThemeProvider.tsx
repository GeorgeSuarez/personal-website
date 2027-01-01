import { useCallback, useMemo, useState, type ReactNode } from "react";
import { ThemeContext } from "./useTheme";
import type { Theme } from "./themes";
import { applyThemeToDocument } from "./themeDom";
import { localStorageThemeStore, readInitialTheme } from "./themeStore";

export function ThemeProvider({ children }: { children: ReactNode }) {
  const [theme, setTheme] = useState<Theme>(readInitialTheme);

  const applyTheme = useCallback((next: Theme) => {
    setTheme(next);
    localStorageThemeStore.write(next);
    applyThemeToDocument(next);
  }, []);

  const contextValue = useMemo(() => ({ theme, setTheme: applyTheme }), [theme, applyTheme]);

  return <ThemeContext.Provider value={contextValue}>{children}</ThemeContext.Provider>;
}
