import type { Layer } from "@/lib/earth/map-tiles";

/** Blue Marble by day, and the lights of 2012: the sharpest pictures of the whole Earth, sea and all, that are free to use. */
const LAYERS: Record<Layer, { name: string; type: string }> = {
  day: { name: "BlueMarble_ShadedRelief_Bathymetry", type: "jpeg" },
  night: { name: "VIIRS_CityLights_2012", type: "jpg" },
};
export const nasaTile = (layer: Layer, level: number, row: number, col: number) =>
  `https://gibs.earthdata.nasa.gov/wmts/epsg4326/best/${LAYERS[layer].name}/default/500m/${level}/${row}/${col}.${LAYERS[layer].type}`;
