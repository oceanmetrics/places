<script lang="ts">
  // one layer's licence + attribution + citation block (used by the place, layer and credits pages)
  import type { Layer } from '@oceanmetrics/places'
  import { manifest } from './data.svelte'
  import { noFileLine, offersFiles, sanitizeHtml, viaTitle } from './helpers'
  import CopyButton from './CopyButton.svelte'
  let { layer, heading = true }: { layer: Layer; heading?: boolean } = $props()
</script>

<table class="kv">
  <tbody>
    {#if layer.source_link?.href}
      <tr>
        <th>Source</th>
        <td><a href={layer.source_link.href} target="_blank" rel="noopener noreferrer">{layer.source_link.title}</a>
          {#if layer.kind === 'raster'}<span class="muted"> · the data stay with the source; maps use its own tiles</span>{/if}
          {#if !offersFiles(layer)}<span class="muted"> · {noFileLine(layer)}</span>{/if}
          {#if layer.kind === 'derived'}<span class="muted"> · drawn by {viaTitle(layer, manifest.layers)}; the data stay internal</span>{/if}</td>
      </tr>
    {/if}
    <tr>
      <th>Licence</th>
      <td>
        {#if layer.license_url}<a href={layer.license_url} target="_blank" rel="noopener noreferrer">{layer.license ?? layer.license_url}</a>
        {:else}{layer.license ?? 'not stated'}{/if}
      </td>
    </tr>
    <tr><th>Attribution</th><td>{@html sanitizeHtml(layer.attribution_html || layer.attribution) || '–'}</td></tr>
    <tr>
      <th>Citation</th>
      <td>
        {#if layer.citation}
          <blockquote>{layer.citation}</blockquote>
          <CopyButton text={layer.citation} label="Copy citation" />
        {:else}–{/if}
      </td>
    </tr>
  </tbody>
</table>
