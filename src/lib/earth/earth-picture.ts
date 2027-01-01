/**
 * The picture of your Earth to share: how big it is, what it says, and where it looks from.
 * Cities and counts only. Whoever gets it learns nobody's name.
 */
import { LOW_ORBIT, clampView, earthAt, frameOf, inFrame, opening, see, type Stage, type View } from "@/lib/earth/camera";
import type { EarthPlace } from "@/lib/earth/earth-types";

/** In CSS pixels, drawn at twice that: 1080 by 1350, the tallest a feed shows whole. The Earth starts below `top`. */
export const PICTURE = { w: 540, h: 675, top: 96, scale: 2 };
export const pictureStage: Stage = { w: PICTURE.w, h: PICTURE.h - PICTURE.top, side: 0, sheet: 0 };

export function totals(places: EarthPlace[]): { people: number; cities: number } {
  return places.reduce((sum, p) => ({ people: sum.people + p.count, cities: sum.cities + (p.towns?.length ?? 1) }), { people: 0, cities: 0 });
}
/** Its two lines. */
export function headline(places: EarthPlace[]): [string, string] {
  const { people, cities } = totals(places);
  return [`${people.toLocaleString()} ${people === 1 ? "person" : "people"},`, `${cities.toLocaleString()} ${cities === 1 ? "city" : "cities"}`];
}

/** Over wherever you turned it to, if anyone is there to see; else over the most people. Always from low orbit: the words need the sky. */
export function pictureView(places: EarthPlace[], turned: View | null): View {
  if (turned) {
    const view = { ...turned, zoom: LOW_ORBIT };
    const e = earthAt(view, pictureStage);
    if (places.some((p) => inFrame(see(e, p), pictureStage))) return view;
  }
  return centered(places, opening(places, pictureStage));
}

/** The nearest view that shows as many people, with their cities around the middle and not along an edge. */
function centered(places: EarthPlace[], from: View): View {
  const { left, right, top, bottom } = frameOf(pictureStage);
  const look = (view: View) => {
    const e = earthAt(view, pictureStage);
    let [people, reach] = [0, 0];
    for (const place of places) {
      const p = see(e, place);
      if (!inFrame(p, pictureStage)) continue;
      people += place.count;
      reach = Math.max(reach, Math.abs((p.x * 2 - left - right) / (right - left)), Math.abs((p.y * 2 - top - bottom) / (bottom - top)));
    }
    return { people, reach };
  };
  let [best, now] = [from, look(from)];
  const { people } = now;
  for (let lat = -14; lat <= 14; lat += 2)
    for (let lon = -20; lon <= 20; lon += 2) {
      const view = clampView({ ...from, lat: from.lat + lat, lon: from.lon + lon });
      const there = look(view);
      if (there.people >= people && there.reach < now.reach) [best, now] = [view, there];
    }
  return best;
}
