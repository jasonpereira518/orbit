/**
 * Side-effect imports that register every origin's hooks with `src/lib/email/origins.ts`.
 * Imported by every entry point that can dispatch or cancel (the drain route, `schedule.ts`,
 * `src/actions/email-sends.ts`, inline dispatchers, smoke tests), so a send dispatched from the
 * drain runs the same hooks as one dispatched from a request.
 */
import "@/lib/email/origin-hooks/follow-up";
import "@/lib/email/origin-hooks/chat";
import "@/lib/email/origin-hooks/agent";
import "@/lib/email/origin-hooks/recruiter";
import "@/lib/email/origin-hooks/compose";
