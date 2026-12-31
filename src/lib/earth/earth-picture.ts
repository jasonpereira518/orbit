/**
 * The picture of your Earth to share: how big it is, what it says, and where it looks from.
 * Cities and counts only. Whoever gets it learns nobody's name.
 */
import { LOW_ORBIT, earthAt, inFrame, opening, see, type Stage, type View } from "@/lib/earth/camera";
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
  return opening(places, pictureStage);
}
