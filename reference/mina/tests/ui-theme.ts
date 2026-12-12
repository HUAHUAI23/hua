/**
 * `MINA_UI_THEME=dark` runs a UI suite with the browser reporting a dark system preference. The app
 * follows the system until a theme is chosen, so every screenshot a suite takes comes out dark.
 * Assertions on light colour values are expected to fail in such a run; it is for looking.
 */
export const uiColorScheme: 'light' | 'dark' = process.env.MINA_UI_THEME === 'dark' ? 'dark' : 'light'

/** Computed token values of `packages/ui/src/styles/globals.css`, per theme, as the browser reports them. */
export const themeTokens = {
  light: {
    background: 'rgb(255, 255, 255)', foreground: 'rgb(55, 53, 47)', muted: 'rgb(247, 246, 243)',
    mutedForeground: 'rgb(120, 119, 116)', accent: 'rgb(241, 241, 239)', border: 'rgb(233, 233, 231)', warning: 'rgb(176, 125, 43)',
  },
  dark: {
    background: 'rgb(25, 25, 24)', foreground: 'rgb(246, 245, 244)', muted: 'rgb(38, 37, 36)',
    mutedForeground: 'rgb(163, 158, 152)', accent: 'rgb(46, 45, 43)', border: 'rgb(58, 57, 55)', warning: 'rgb(211, 164, 95)',
  },
} as const

/** The tokens of the theme this run renders in, so measured colours hold in either scheme. */
export const themed = themeTokens[uiColorScheme]
