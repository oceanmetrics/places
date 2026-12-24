<script lang="ts">
  import '@oceanmetrics/nav/define'
  import { onMount } from 'svelte'
  import { BASE, loadManifest, manifest, searchPlaces, shown } from './lib/data.svelte'
  import { layerLabel } from '@oceanmetrics/places'
  import { CHANGES_HREF, FEEDBACK_HREF, navItems } from './lib/navItems'
  import { gaId } from './lib/ga'
  import { navSearchTarget, placeHref, withBase } from './lib/helpers'
  import { loc, navigate, route, startRouter } from './lib/router.svelte'
  import { theme, toggleTheme } from './lib/theme.svelte'
  import Home from './pages/Home.svelte'
  import Place from './pages/Place.svelte'
  import LayerPage from './pages/LayerPage.svelte'
  import Credits from './pages/Credits.svelte'
  import Docs from './pages/Docs.svelte'

  let bar: HTMLElement
  // analytics only when the build had VITE_GA_ID (the bar loads it; lib/ga.ts)
  const GA_ID = gaId()
  onMount(() => {
    startRouter(); loadManifest()
    // the bar's place search: Places is the target itself, so a url on this origin routes in-app; others fall through to the bar
    const onSearch = (e: Event) => {
      const to = navSearchTarget((e as CustomEvent<{ url: string }>).detail.url, location.origin)
      if (to) { e.preventDefault(); navigate(to) }
    }
    bar.addEventListener('om-nav-search', onSearch)
    // a place chosen from the bar's suggestions (nav 0.5.0): its page, routed in-app like the search
    const onPick = (e: Event) => {
      const to = navSearchTarget((e as CustomEvent<{ suggestion: { href: string } }>).detail.suggestion.href, location.origin)
      if (to) { e.preventDefault(); navigate(to) }
    }
    bar.addEventListener('om-nav-pick', onPick)
    // the suggestions as one types, from this site's own search (a lazy chunk: the entry is at its budget)
    let off: (() => void) | undefined, gone = false
    const titleOf = (c: string) => { const l = manifest.layers.find((x) => x.collection === c); return l ? layerLabel(l) : c }
    import('./lib/navSuggest').then(({ attachSuggest, navSuggestions, NAV_SUGGEST_MAX }) => {
      if (!gone) off = attachSuggest(bar, async (q) => navSuggestions((await searchPlaces(q, NAV_SUGGEST_MAX * 2)).hits, titleOf, (id) => placeHref(id, BASE, location.origin)))
    }).catch(() => {})
    return () => {
      gone = true; off?.()
      bar.removeEventListener('om-nav-search', onSearch); bar.removeEventListener('om-nav-pick', onPick)
    }
  })

  const r = $derived((loc.path, route()))
  const nav = [
    { href: '/', label: 'Map', name: 'home' },
    { href: '/credits', label: 'Credits', name: 'credits' },
    { href: '/docs', label: 'Data', name: 'docs' },
  ]
  const here = $derived(r.name === 'place' || r.name === 'layer' ? 'home' : r.name)

  // the place and layer pages set their own title (the prerendered shell already carries it, scripts/shell-lib.mjs)
  $effect(() => {
    if (r.name === 'place' || r.name === 'layer') return
    const t = { home: 'Places', credits: 'Credits', docs: 'Docs', notfound: 'Not found' }[r.name]
    document.title = `${t} · Ocean Metrics marine gazetteer`
  })
</script>

<!-- "What changed" is the alerts page, as in the Dashboards app; on a Place page the Atlas door opens the atlas on the place (navItems.ts) -->
<!-- the home page has its own place search (with its layer filter), so the bar's field is off there: one search box a page (Ben 2026-12-22) -->
<om-nav bind:this={bar} current="places" data-ga={GA_ID || undefined} changes-href={CHANGES_HREF} items={r.name === 'place' ? navItems(shown.place) : undefined}
  search-href={new URL(withBase('/', BASE), location.origin).href} nosearch={r.name === 'home' ? '' : undefined}>
  <nav class="app-nav" aria-label="Places">
    {#each nav as n}
      <a href={withBase(n.href, BASE)} aria-current={here === n.name ? 'page' : undefined}>{n.label}</a>
    {/each}
    <a href={FEEDBACK_HREF} target="_blank" rel="noopener">Feedback</a>
  </nav>
  <button class="theme-toggle" type="button" onclick={toggleTheme}
    aria-label={theme.dark ? 'Switch to light theme' : 'Switch to dark theme'}
    title={theme.dark ? 'Switch to light theme' : 'Switch to dark theme'}>
    {#if theme.dark}
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="4.2" /><path d="M12 2.5v2.4M12 19.1v2.4M2.5 12h2.4M19.1 12h2.4M5 5l1.7 1.7M17.3 17.3L19 19M19 5l-1.7 1.7M6.7 17.3L5 19" /></svg>
    {:else}
      <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M20.3 14.6A8.4 8.4 0 0 1 9.4 3.7a.6.6 0 0 0-.8-.74 9.6 9.6 0 1 0 12.44 12.44.6.6 0 0 0-.74-.8z" /></svg>
    {/if}
  </button>
</om-nav>

{#if r.name === 'home'}
  <Home />
{:else if r.name === 'place'}
  {#key r.id}<Place id={r.id} />{/key}
{:else if r.name === 'layer'}
  {#key r.slug}<LayerPage slug={r.slug} />{/key}
{:else if r.name === 'credits'}
  <Credits />
{:else if r.name === 'docs'}
  <Docs />
{:else}
  <main class="page">
    <h1>Page not found</h1>
    <p><a href={withBase('/', BASE)}>Back to the map</a></p>
  </main>
{/if}

{#if r.name !== 'home'}
  <footer class="site-footer">Data: <a href={BASE}>{BASE}</a> · Every feature carries its licence and attribution · <a href={withBase('/credits', BASE)}>Credits</a></footer>
{/if}
