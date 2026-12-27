import { createContext, useContext, useEffect, useState } from "react";

// A "ground" is a dark palette — the eight surface tokens in index.css. Light mode
// ignores it entirely; it only decides what dark looks like. To add one, copy a
// html.dark[data-ground] block in index.css and add its key here.
export const GROUNDS = [
  { key: "midnight", label: "Midnight", swatch: "#101729" },
  { key: "espresso", label: "Espresso", swatch: "#1e1813" },
  { key: "petrol", label: "Petrol", swatch: "#0c1b20" },
  { key: "aubergine", label: "Aubergine", swatch: "#1b1324" },
] as const;

export type Ground = (typeof GROUNDS)[number]["key"];

export const DEFAULT_GROUND: Ground = "midnight";

const GROUND_KEY = "ground";

function readGround(): Ground {
  const stored = localStorage.getItem(GROUND_KEY);
  return GROUNDS.some((g) => g.key === stored) ? (stored as Ground) : DEFAULT_GROUND;
}

type ThemeContextValue = {
  isDark: boolean;
  toggle: () => void;
  ground: Ground;
  setGround: (ground: Ground) => void;
};

export const ThemeContext = createContext<ThemeContextValue | null>(null);

export function useThemeState(): ThemeContextValue {
  const [isDark, setIsDark] = useState(() => document.documentElement.classList.contains("dark"));
  const [ground, setGround] = useState<Ground>(readGround);

  useEffect(() => {
    document.documentElement.classList.toggle("dark", isDark);
    localStorage.setItem("theme", isDark ? "dark" : "light");
  }, [isDark]);

  useEffect(() => {
    document.documentElement.dataset.ground = ground;
    localStorage.setItem(GROUND_KEY, ground);
  }, [ground]);

  return { isDark, toggle: () => setIsDark((v) => !v), ground, setGround };
}

export function useTheme() {
  const ctx = useContext(ThemeContext);
  if (!ctx) throw new Error("useTheme must be used within ThemeContext.Provider");
  return ctx;
}
