<script lang="ts">
  // the layer page's places by region (rules and the read in layerRegions.ts). the file is read once the section's mark
  // comes near the screen, and nothing is drawn until it is in: a missing or unreadable file leaves the page as it was.
  // a group's links are drawn only while it is open, so a layer of 13,000 places costs nothing until one is opened.
  import { placePath, withBase } from './helpers'
  import { collectionIndexUrl, countLine, readRegions, repeatedNames, shown, startOpen, GROUP_PAGE, type RegionGroup } from './layerRegions'

  let { slug, base }: { slug: string; base: string } = $props()
  let groups = $state<RegionGroup[] | null>(null)
  let open = $state<Record<string, boolean>>({})
  let all = $state<Record<string, boolean>>({})
  let mark: HTMLElement

  $effect(() => {
    const url = collectionIndexUrl(base, slug)
    let live = true
    groups = null
    const io = new IntersectionObserver((es) => {
      if (!es.some((e) => e.isIntersecting)) return
      io.disconnect()
      void readRegions(url).then((g) => {
        if (!live || !g) return
        const o = startOpen(g)
        open = Object.fromEntries(g.map((x) => [x.label, o]))
        all = {}
        groups = g
      })
    }, { rootMargin: '400px 0px' })
    io.observe(mark)
    return () => { live = false; io.disconnect() }
  })
</script>

<div bind:this={mark}></div>
{#if groups}
  <section aria-labelledby="by-region">
    <h2 id="by-region">Places by region</h2>
    <p class="muted">{countLine(groups)} A region is the FAO major fishing area that holds a point on the place.</p>
    {#each groups as g (g.label)}
      <details class="grp" open={open[g.label]} ontoggle={(e) => { open[g.label] = e.currentTarget.open }}>
        <summary>{g.label} <span class="muted">({g.places.length.toLocaleString('en-US')})</span></summary>
        {#if open[g.label]}
          {@const twice = repeatedNames(g.places)}
          <ul>
            {#each shown(g, all[g.label]) as p (p.id)}
              <li><a href={withBase(placePath(p.id), base)}>{p.name}</a>{#if twice.has(p.name)} <code>{p.id}</code>{/if}</li>
            {/each}
          </ul>
          {#if g.places.length > GROUP_PAGE && !all[g.label]}
            <button class="btn secondary small" onclick={() => { all[g.label] = true }}>Show all {g.places.length.toLocaleString('en-US')}</button>
          {/if}
        {/if}
      </details>
    {/each}
  </section>
{/if}

<style>
  .grp { border-bottom: 1px solid var(--border); padding: 5px 0; }
  .grp summary { cursor: pointer; font-weight: 600; }
  ul { columns: 15rem; column-gap: 1.5rem; margin: 6px 0 8px; padding-left: 1.1rem; font-size: 14px; }
  li { break-inside: avoid; }
</style>
