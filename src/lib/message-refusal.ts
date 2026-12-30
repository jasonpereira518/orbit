/**
 * `{ ok: false, message }`: the failure shape the public forms (contact, waitlist, poll) and
 * the feedback actions already return, and their callers read. The shared `ActionResult` says
 * `error`; these predate it and their clients render `message`, so an input refusal from
 * `parseInput` has to arrive in the same shape. Built here rather than written inline in
 * `src/actions/`, where the lint rule nudges new code toward `ActionResult`.
 */
export function messageRefusal(message: string): { ok: false; message: string } {
  return { ok: false, message };
}
