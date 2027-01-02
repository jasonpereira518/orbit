import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ContactSnapshot } from "@contract";
import { headlineFor, homeHeadline } from "@/panel/state/headline";
import type { Route } from "@/panel/state/route";

/** Half past eight in the morning, in whatever zone this runs in. */
const NOW = new Date(2026, 11, 30, 8, 30);
beforeEach(() => void vi.useFakeTimers({ now: NOW }));
afterEach(() => void vi.useRealTimers());

/** That many days back, at this hour. */
const ago = (days: number, hour = 8) => new Date(2026, 11, 30 - days, hour).toISOString();

const contact = (over: Partial<ContactSnapshot> = {}): ContactSnapshot => ({
  id: "contact-amara",
  fullName: "Amara Osei",
  preferredName: null,
  company: null,
  title: null,
  location: null,
  linkedinUrl: null,
  xHandle: null,
  photoUrl: null,
  relationshipScore: 3,
  priorityLevel: 1,
  closeness: 0.5,
  closenessTier: "mid",
  lastInteractionAt: null,
  daysSinceLastInteraction: null,
  nextFollowUpAt: null,
  followUpStatus: null,
  isFollowUpOverdue: false,
  tags: [],
  keyFacts: [],
  sharedInterests: [],
  opportunities: [],
  openActionItems: [],
  aiSummary: null,
  notesPreview: null,
  recentInteractions: [],
  openReminders: [],
  ...over,
});

const say = (
  name: Exclude<Route["name"], "home">,
  over: Partial<Parameters<typeof headlineFor>[0]> = {}
) => headlineFor({ route: { name }, contact: null, pageName: "Luis Marte", offline: false, ...over });
const known = (over: Partial<ContactSnapshot>) => say("known", { contact: contact(over) });
const overdue = (nextFollowUpAt: string | null) => known({ isFollowUpOverdue: true, nextFollowUpAt });

it("a follow-up that is overdue comes first, however long ago you spoke", () => {
  expect(known({ isFollowUpOverdue: true, nextFollowUpAt: ago(21), lastInteractionAt: ago(150) })).toBe(
    "You were due to follow up with Amara 3 weeks ago"
  );
});

it.each([
  [ago(0, 7), "today"],
  [ago(1), "yesterday"],
  [ago(1, 23), "yesterday"], // last night: under ten hours ago, but not today
  [ago(3), "3 days ago"],
  [ago(21), "3 weeks ago"],
  [ago(150), "5 months ago"],
  [ago(500), "over a year ago"],
])("one due at %s reads as a sentence", (due, when) => {
  expect(overdue(due)).toBe(`You were due to follow up with Amara ${when}`);
});

it("one with no date still does", () => {
  expect(overdue(null)).toBe("You were due to follow up with Amara");
});

it("someone you have spoken with", () => {
  expect(known({ lastInteractionAt: ago(150) })).toBe("You last spoke with Amara 5 months ago");
  expect(known({ lastInteractionAt: ago(1, 23) })).toBe("You last spoke with Amara yesterday");
});

it("someone you never have", () => {
  expect(known({})).toBe("You haven't spoken with Amara yet");
});

it("uses the name they go by", () => {
  expect(known({ preferredName: "Ama", lastInteractionAt: ago(150) })).toBe("You last spoke with Ama 5 months ago");
  expect(known({ preferredName: "" })).toBe("You haven't spoken with Amara yet");
});

it("someone new, with a name or without", () => {
  expect(say("new")).toBe("Luis is new to your orbit");
  expect(say("new", { pageName: "  Luis   Marte " })).toBe("Luis is new to your orbit");
  for (const pageName of [null, "", " "]) expect(say("new", { pageName })).toBe("Someone new to your orbit");
});

it("a name is never only in the band", () => {
  const names = [
    known({ isFollowUpOverdue: true, nextFollowUpAt: ago(21) }),
    known({ isFollowUpOverdue: true }),
    known({ lastInteractionAt: ago(150) }),
    known({}),
  ];
  for (const headline of names) expect(headline).toContain("Amara");
  expect(say("new")).toContain("Luis");
});

it.each([
  ["ambiguous", "Is this someone you know?"],
  ["roster", "Who's on the guest list"],
  ["connections", "Your connections"],
  ["scan", "Who do you know here?"],
  ["signed-out", "Sign in to use Orbit here"],
  ["error", "Orbit couldn't check this page"],
] as const)("%s: %s", (name, headline) => {
  expect(say(name)).toBe(headline);
});

it("offline with nothing saved", () => {
  expect(say("error", { offline: true })).toBe("Orbit can't be reached");
});

it("offline with someone saved is still about them", () => {
  expect(say("known", { contact: contact(), offline: true })).toBe("You haven't spoken with Amara yet");
});

it("says nothing while loading, nor on Home, which writes its own", () => {
  expect(say("loading")).toBe(null);
  const home: Route = { name: "home", reason: "no-grant", detail: null, lostAccess: false };
  expect(headlineFor({ route: home, contact: null, pageName: null, offline: false })).toBe(null);
});

it.each([
  [{ total: 0, failed: false }, "Nothing due today"],
  [{ total: 1, failed: false }, "1 thing due today"],
  [{ total: 3, failed: false }, "3 things due today"],
  [{ total: null, failed: true }, "Couldn't load your reminders"],
  [{ total: null, failed: false }, "Find anyone in your orbit"],
])("Home, with %o: %s", (due, headline) => {
  expect(homeHeadline(due)).toBe(headline);
});
