import { CLOSEST_LEVEL, TILE, gridOf } from "@/lib/earth/map-tiles";

/**
 * The European Space Agency's WorldCover project: the land from its Sentinel-2 satellites in 2021,
 * free to use with the credit at the foot of the Places list. Its server cuts any piece you ask
 * for, so it cuts NASA's squares. It draws each one when asked, which takes it a few seconds.
 */
export const EUROPE = "https://titiler.terrascope.be/wms";

export function europeTile(row: number, col: number): string {
  const { deg } = gridOf(CLOSEST_LEVEL);
  const [north, west] = [90 - row * deg, col * deg - 180];
  const ask = { SERVICE: "WMS", REQUEST: "GetMap", VERSION: "1.3.0", LAYERS: "esa-worldcover-s2rgbnir-10m-2021-v2_tcc", STYLES: "", FORMAT: "image/jpeg", CRS: "EPSG:4326", BBOX: [north - deg, west, north, west + deg].join(), WIDTH: String(TILE), HEIGHT: String(TILE), TIME: "2021-01-01" };
  return `${EUROPE}?${new URLSearchParams(ask)}`;
}
