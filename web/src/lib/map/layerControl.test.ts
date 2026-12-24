// what the control under the place map has of its own (the rest of its rules and their tests are `@oceanmetrics/map/layers`'
// since map 0.7.0): the variables the metrics catalog has no value of at the place, and the other layer offered under the
// one-click default
import { describe, expect, it } from 'vitest'
import { MISSING_DATASET } from '@oceanmetrics/map/layers'
import { DEFAULT_LAYER } from '../thenNow'
import { FALLBACK_LAYER, fallbackLayer, noDataLayers } from './layerControl'

describe('the layers that fit the place', () => {
  it('the variables without a value at the place: rows for it, none with a value', () => {
    const rows = [
      { place_id: 'P', indicator: 'erddap:glob:thetao:mean', last_value: null },
      { place_id: 'P', indicator: 'erddap:glob:thetao:max', last_value: null },
      { place_id: 'P', indicator: 'erddap:glob:so:mean', last_value: null },
      { place_id: 'P', indicator: 'erddap:glob:so:max', last_value: 35.1 },
      { place_id: 'Q', indicator: 'erddap:ice:siconc:mean', last_value: null },
      { place_id: 'P', indicator: 'sst_mean', last_value: null },
    ]
    expect([...noDataLayers(rows, 'P')]).toEqual(['grid:glob:thetao'])
  })
})

describe('another layer when the default one is not on its server', () => {
  const missing = `no data: erddap.oceanmetrics.io ${MISSING_DATASET}`
  const catalog = [{ id: 'jplMURSST41mday' }, { id: 'dhw_5km' }]

  it('offers Coral Reef Watch SST under the one-click default when its server says it does not hold it', () => {
    expect(fallbackLayer(DEFAULT_LAYER, missing, catalog)).toBe(FALLBACK_LAYER)
    expect(FALLBACK_LAYER).toBe('grid:dhw_5km:CRW_SST')
  })

  it('offers nothing for another failure, another layer, a layer that draws, or a catalog without the other one', () => {
    expect(fallbackLayer(DEFAULT_LAYER, 'no data: erddap.oceanmetrics.io did not answer (HTTP 503 Service Unavailable, 6 tries)', catalog)).toBeNull()
    expect(fallbackLayer('grid:cmems_salinity:sos', missing, catalog)).toBeNull()
    expect(fallbackLayer(FALLBACK_LAYER, missing, catalog)).toBeNull()
    expect(fallbackLayer(DEFAULT_LAYER, null, catalog)).toBeNull()
    expect(fallbackLayer(null, missing, catalog)).toBeNull()
    expect(fallbackLayer(DEFAULT_LAYER, missing, [{ id: 'jplMURSST41mday' }])).toBeNull()
  })
})
