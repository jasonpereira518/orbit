/**
 * Radar v3 calendar invite slot selection smoke (pure).
 *
 * Asserts `selectFreeInviteSlots` and `prepareSuggestedCalendarInvite` pick conflict-free
 * slots in the user's local timezone, skip busy meetings and weekends, and never emit UTC
 * 10:00 AM when the user is in e.g. America/New_York.
 *
 * Run: npx tsx scripts/smoke-radar-invites-slots.ts
 */
import { localClock } from "../src/lib/radar/digest";
import { prepareSuggestedCalendarInvite, selectFreeInviteSlots } from "../src/lib/radar/invites";
import { checker } from "./smoke/check";

const t = checker();

// Monday, Nov 9 2026 09:00 AM EST (14:00 UTC)
const NOW = new Date("2026-11-09T14:00:00.000Z");
const TZ = "America/New_York";

// Block all of Tuesday morning (09:00 - 13:00 EST = 14:00 - 18:00 UTC)
// and all of Wednesday (09:00 - 18:00 EST = 14:00 - 23:00 UTC)
const busy = [
  {
    startAt: new Date("2026-11-10T14:00:00.000Z"),
    endAt: new Date("2026-11-10T18:00:00.000Z"),
    allDay: false,
    selfResponse: "accepted",
  },
  {
    startAt: new Date("2026-11-11T14:00:00.000Z"),
    endAt: new Date("2026-11-11T23:00:00.000Z"),
    allDay: false,
    selfResponse: "accepted",
  },
  // Declined meeting on Thursday morning must NOT block Thursday 10:00 AM EST
  {
    startAt: new Date("2026-11-12T15:00:00.000Z"),
    endAt: new Date("2026-11-12T16:00:00.000Z"),
    allDay: false,
    selfResponse: "declined",
  },
];

const slots = selectFreeInviteSlots(busy, NOW, TZ);
t.check("returns 3 conflict-free slots", slots.length === 3, JSON.stringify(slots));

// First slot should be Tuesday 1:00 PM EST (18:00 UTC) because Tuesday morning is blocked
t.check(
  "first slot skips Tuesday morning conflict and lands at 1:00 PM EST",
  slots[0]?.startTime === "2026-11-10T18:00:00.000Z",
  slots[0]?.startTime
);

// Second slot skips fully-blocked Wednesday and picks Thursday (not blocked by declined meeting)
t.check(
  "second slot skips fully busy Wednesday and lands on Thursday",
  slots[1]?.startTime.startsWith("2026-11-12T") === true,
  slots[1]?.startTime
);

// Fallback slots (no calendar connected) respect local timezone working hours
const invite = prepareSuggestedCalendarInvite({ fullName: "Ada Lovelace", email: "ada@test" }, "Catch up", NOW, TZ);
t.check("fallback invite carries 3 local slots", (invite.proposedSlots?.length ?? 0) === 3);
const firstHourEst = localClock(new Date(invite.proposedStartTime), TZ).hour;
t.check("fallback slot is in local working hours (10am EST), never 10am UTC", firstHourEst === 10, `hour=${firstHourEst}`);

t.done("radar invite slots");
