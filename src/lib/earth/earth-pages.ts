/** Reading on in a list whose pages move under it: whoever is given a city, here or in another tab, leaves it. */
import { EARTH_PAGE, type EarthPeople } from "@/lib/earth/earth-types";

/** The next people after `seen`, of whom `still` are in the list as far as this page knows. */
export async function nextPeople(read: (page: number) => Promise<EarthPeople>, seen: { id: string }[], still: number): Promise<EarthPeople> {
  for (let page = Math.floor(still / EARTH_PAGE); ; page++) {
    const got = await read(page);
    const people = got.people.filter((p) => !seen.some((s) => s.id === p.id));
    // A page of people who are all here already would leave a button that does nothing.
    if (people.length > 0 || !got.more) return { people, more: got.more };
  }
}
