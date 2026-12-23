/// <reference types="svelte" />
/// <reference types="vite/client" />
interface ImportMetaEnv {
  /** the storage host (@oceanmetrics/catalog/storage): storage | s3 | preview | an https url; default the package's */
  readonly VITE_OM_STORAGE?: string
  /** gazetteer root, default https://storage.oceanmetrics.io/gazetteer/ */
  readonly VITE_PLACES_BASE?: string
  /** indicators catalog root, default https://storage.oceanmetrics.io/indicators/ */
  readonly VITE_INDICATORS_BASE?: string
  /** the GA4 measurement id (the repository variable VITE_GA_ID); unset = no analytics */
  readonly VITE_GA_ID?: string
}

// the shared bar (@oceanmetrics/nav), a custom element: its attributes as Svelte sees them
declare namespace svelteHTML {
  interface IntrinsicElements {
    'om-nav': import('svelte/elements').HTMLAttributes<HTMLElement> & {
      current?: string; theme?: 'light' | 'dark'; 'changes-href'?: string; 'search-href'?: string; 'collapse-at'?: string | number; items?: string; nosearch?: string; 'data-ga'?: string; 'data-ga-keep'?: string
    }
    // the colour scale (@oceanmetrics/map/ramp, map 0.5.0)
    'om-ramp': import('svelte/elements').HTMLAttributes<HTMLElement> & {
      colors?: string; min?: number; max?: number; units?: string; ticks?: string | number; palette?: string; 'default-palette'?: string
      palettes?: string; 'no-reverse'?: string; choose?: string; quiet?: boolean | string; marker?: number; 'marker-label'?: string; label?: string
      onpalettechange?: (e: CustomEvent<{ palette: string }>) => void
      /** the colour scale in the bar's chooser (map 0.10.0) */
      'scale-modes'?: string; scale?: string; 'scale-context'?: string; 'scale-note'?: string
      onscalechange?: (e: CustomEvent<{ scale: string | null }>) => void
      onchooseropen?: (e: Event) => void
    }
  }
}
