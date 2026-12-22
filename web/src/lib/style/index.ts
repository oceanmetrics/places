// the style chunk (web 0.10.0), one lazy root for the map and the home page's control: the rules the map draws every layer
// with (draw.ts, asked for by data.svelte.ts `styleRules` beside the map), the swatch button and the control of each layer,
// and the move of an old link's colour and width into `ovs=` (styleQuery.ts). one root, not two: a root of the rules alone
// moved the places client (client.js, map.js, search.js) out of the entry into chunks of their own, 1.2 kB more on the first
// load (rolldown 1.x under Vite 8.3, 2026-12-22). nothing of it is on the first load.
export { default as StyleButton } from './StyleButton.svelte'
export { default as StylePanel } from './StylePanel.svelte'
export { hasLegacy, migrate } from './styleQuery'
export { optionsOf, planOf, rampColours, rampsToMake } from './draw'
