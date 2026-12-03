// Bridge to the Crowdin host for apps embedded in the Crowdin iframe via
// https://cdn.crowdin.com/apps/dist/iframe.js (the AP global). CSS custom
// properties never cross the iframe boundary, so the host palette must be
// pulled: request it with AP.getCssVariables and write it onto <html> - the
// @crowdin/app-theme CSS then resolves its var(--crowdin-*) references to
// live host values. Everything no-ops outside the iframe (local dev), where
// that CSS falls back to the canonical Crowdin values.

export type CrowdinThemeMode = "light" | "dark"

type CssVariables = Record<string, string>

interface CrowdinHost {
  getTheme?: (callback: (theme: string) => void) => void
  getCssVariables?: (callback: (variables: CssVariables) => void) => void
  events?: {
    on?: (event: string, callback: (data?: unknown) => void) => void
  }
}

// Deliberately not a global Window augmentation: consumers commonly declare
// their own AP global and interface merging would conflict on any type
// mismatch. A local cast keeps this file free of global-scope footprint.
function host(): CrowdinHost | undefined {
  if (typeof window === "undefined") return undefined
  return (window as Window & { AP?: CrowdinHost }).AP
}

let appliedHostVariables = new Set<string>()

export function applyCrowdinCssVariables() {
  host()?.getCssVariables?.((variables) => {
    const nextHostVariables = new Set<string>()
    for (const [name, value] of Object.entries(variables)) {
      // The --color-* passthrough mirrors the apps SDK on purpose: it lets
      // the host pin Tailwind-level tokens directly, at the cost of such a
      // host value overriding a local @theme name if the two ever collide.
      if (name.startsWith("--crowdin-") || name.startsWith("--color-")) {
        nextHostVariables.add(name)
        document.documentElement.style.setProperty(name, value)
      }
    }
    // A variable the host no longer sends must not keep its old value
    for (const name of appliedHostVariables) {
      if (!nextHostVariables.has(name)) {
        document.documentElement.style.removeProperty(name)
      }
    }
    appliedHostVariables = nextHostVariables
  })
}

// iframe.js is typically loaded async, so AP may appear after the app
// mounts; probe for a while before concluding we are outside the iframe.
const PROBE_INTERVAL_MS = 250
const PROBE_LIMIT = 40

// One theme store for the whole page, not one subscription per consumer. A
// page can mount several React roots, and a state per consumer let them
// disagree and asked the host once per consumer.
type CrowdinThemeListener = (mode: CrowdinThemeMode) => void

const themeListeners = new Set<CrowdinThemeListener>()
let currentThemeMode: CrowdinThemeMode | undefined
let hostWiringStarted = false

function setThemeMode(mode: CrowdinThemeMode) {
  if (mode === currentThemeMode) return
  currentThemeMode = mode
  themeListeners.forEach((listener) => listener(mode))
}

// Never torn down: AP offers no way to unsubscribe, and the host palette
// should stay applied for as long as the page lives.
function startHostWiring() {
  if (hostWiringStarted || typeof window === "undefined") return
  hostWiringStarted = true

  const wire = (ap: CrowdinHost) => {
    const sync = () => {
      ap.getTheme?.((theme) => setThemeMode(theme === "dark" ? "dark" : "light"))
      applyCrowdinCssVariables()
    }
    sync()
    ap.events?.on?.("theme.changed", sync)
  }

  const probe = (attemptsLeft: number) => {
    const ap = host()
    if (ap?.getTheme) {
      wire(ap)
    } else if (attemptsLeft > 0) {
      setTimeout(() => probe(attemptsLeft - 1), PROBE_INTERVAL_MS)
    }
  }
  probe(PROBE_LIMIT)
}

// The host theme mode, or undefined until the host answers (and always
// outside the Crowdin iframe).
export function getCrowdinThemeMode(): CrowdinThemeMode | undefined {
  return currentThemeMode
}

// Calls the listener on every host theme mode change and keeps the host
// palette applied. Returns a function that removes the listener.
export function subscribeCrowdinTheme(listener: CrowdinThemeListener) {
  themeListeners.add(listener)
  startHostWiring()

  return () => {
    themeListeners.delete(listener)
  }
}

// Reports the host theme mode (now and on every host theme change) and
// keeps the host palette applied. Outside the Crowdin iframe it never
// fires. Returns a cancel function that mutes the callback.
export function onCrowdinTheme(onMode: (mode: CrowdinThemeMode) => void) {
  const knownMode = currentThemeMode
  const cancel = subscribeCrowdinTheme(onMode)
  if (knownMode) onMode(knownMode)

  return cancel
}
