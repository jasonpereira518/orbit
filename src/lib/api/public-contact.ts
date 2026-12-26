/**
 * The one contact shape Orbit shows the outside world: the public API's search and create
 * responses, and every webhook payload that carries a contact.
 *
 * `GET /api/v1/contacts` doubles as Zapier's `performList` for the `contact.created` trigger,
 * so its items must stay byte-identical to the webhook's `data.object`: Zapier shows the polled
 * sample when someone builds a Zap, and a mismatch means the fields they map at design time
 * are not the fields they receive at run time. One function, used by both, keeps them equal.
 */
export type PublicContactRow = {
  id: string;
  fullName: string;
  company?: string | null;
  title?: string | null;
  email?: string | null;
  location?: string | null;
  linkedinUrl?: string | null;
  closenessTier?: string | null;
  lastInteractionAt?: Date | string | null;
};

export function publicContact(c: PublicContactRow) {
  return {
    id: c.id,
    name: c.fullName,
    company: c.company ?? null,
    title: c.title ?? null,
    email: c.email ?? null,
    location: c.location ?? null,
    linkedinUrl: c.linkedinUrl ?? null,
    closenessTier: c.closenessTier ?? null,
    lastInteractionAt: c.lastInteractionAt ? new Date(c.lastInteractionAt).toISOString() : null,
  };
}

export type PublicContact = ReturnType<typeof publicContact>;

/**
 * The fields a `contact.updated` event is about. Closeness and last-interaction move on their
 * own (scoring, a logged note) and are not edits to the person, so they never raise one.
 */
const EDITABLE: ReadonlyArray<keyof PublicContact> = ["name", "company", "title", "email", "location", "linkedinUrl"];

export function publicContactChanged(before: PublicContact, after: PublicContact): boolean {
  return EDITABLE.some((field) => before[field] !== after[field]);
}
