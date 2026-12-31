import { authErrorResponse, rateLimitGuard } from "@/lib/api/route-error";
import { sameOriginGuard } from "@/lib/api/same-origin";
import { after, NextResponse } from "next/server";
import { chatMessages, type ChatRecommendation } from "@/db/schema";
import { discardCountAfter, NotLastTurnError, resolveVersionTarget, truncateAfter } from "@/lib/chat-versions";
import { getDb } from "@/db";
import { completeJsonOn } from "@/lib/ai";
import { resolveAiAccess, type AiAccess } from "@/lib/ai-access";
import { requireAuthenticatedUser, type AuthenticatedUser } from "@/lib/auth";
import { buildChatBlocks, prepareChatContext } from "@/lib/chat-context";
import { expandLists, peopleIdsIn, stripInvalidDirectives } from "@/lib/chat-directives";
import { normalizeDraftBlocks } from "@/lib/chat-draft-block";
import { createDraftStreamScrubber } from "@/lib/message-format";
import { rollBackApplied } from "@/lib/chat-auto-apply";
import { answerDeadlineMs, answerWithLookups, type ChatMode } from "@/lib/chat-agent-loop";
import { sanitizeAttachments } from "@/lib/chat-attachments";
import { isHandle } from "@/lib/meeting-context";
import { CHAT_QUESTION_TOO_LONG_MESSAGE, isChatQuestionTooLong } from "@/lib/chat-question";
import {
  discardEmptyThread,
  discardUnansweredQuestion,
  persistAssistantTurn,
  supersedeDanglingQuestion,
  touchThread,
  trackChatAnswerFailed,
  readTurnSteers,
  wasTurnStopped,
} from "@/lib/chat-persist";
import { isUuid } from "@/lib/input/ids";
import { createStepEmitter, deriveFollowUps, plural } from "@/lib/chat-steps";
import { generateChatTitle, settleWithin, TITLE_GRACE_MS } from "@/lib/chat-title";
import { formatSse, type ChatStreamEvent } from "@/lib/chat-stream-protocol";
import { labelAnswer } from "@/lib/chat-abstention";
import { citedIds, stripUnresolvedMarkers } from "@/lib/chat-evidence";
import { pinCitations } from "@/lib/chat-evidence-snippet";
import type { StoredProposedAction } from "@/lib/chat-proposed-actions";
import { friendlyError } from "@/lib/errors";
import { traced } from "@/lib/perf-trace";
import { RATE_LIMITS, consumeBucket } from "@/lib/rate-limit";
import { TOAST_COPY } from "@/lib/toast-copy";
import { reportedFailure, reportError } from "@/lib/report-error";
import { createStreamRedactor } from "@/lib/ai-security";
import { scrubModelText } from "@/lib/sentry-scrub";
import { requireVisibleSurface } from "@/lib/surface-visibility";
import { ANSWER_NOW, decideDeepForTurn, deepStep, parseDeepChoice } from "@/lib/chat-deep-decision";
import { classifyWebNeed, decideWebForTurn, parseWebChoice, webStep } from "@/lib/chat-web-decision";
import { chatWebAvailability } from "@/lib/chat-web-availability";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

/**
 * Streaming chat, the one path every chat answer takes (the page and the ask bar). It streams
 * the prose as the model produces it and sends the recommendations once the stream ends.
 * Retrieval and persistence live in `prepareChatContext` and `persistAssistantTurn`.
 *
 * Retrieval runs inside the stream rather than before it, so each stage can narrate itself
 * as `step` events — see `@/lib/chat-steps`. That is also why the headers now flush almost
 * immediately instead of after several seconds of search.
 *
 * Errors are split by what has already been sent. Auth, rate limiting and body validation
 * happen before the stream opens and return a JSON body with a real status; anything from
 * retrieval onwards arrives as an `error` event, because the status line is long gone.
 */
export async function POST(request: Request) {
  // The answer's deadlines count from here, not from its own start: retrieval has already
  // spent part of `maxDuration` by the time it runs.
  const requestStartedAt = Date.now();
  let userId: string;
  let settings: AuthenticatedUser["settings"];
  try {
    // `requireUserForSurface("page.chat")`, unrolled to keep the `user_settings` row the auth
    // gate reads: `cache()` is a pass-through in a route handler, so the AI gate below would
    // otherwise read the same row again. Same checks, same errors, same order.
    ({ userId, settings } = await requireAuthenticatedUser());
    await requireVisibleSurface(userId, "page.chat");
  } catch (err) {
    return authErrorResponse(err, "Sign in to chat");
  }

  // Cookie-authenticated and reads JSON: refuse a cross-site caller before spending a bucket
  // unit on it (audit L-01 — this was the one cookie route without the check).
  const refused = sameOriginGuard(request, { json: true });
  if (refused) return refused;

  const limited = await rateLimitGuard(() => consumeBucket("chat", userId, RATE_LIMITS.chat));
  if (limited) return limited;

  const body = (await request.json().catch(() => null)) as
    | {
        question?: unknown;
        threadId?: unknown;
        contactId?: unknown;
        contextContactIds?: unknown;
        versionOf?: unknown;
        timeZone?: unknown;
        turnId?: unknown;
        attachments?: unknown;
        mode?: unknown;
        web?: unknown;
      }
    | null;
  const threadId = typeof body?.threadId === "string" ? body.threadId : null;
  const contactId = typeof body?.contactId === "string" ? body.contactId : null;
  // Minted by the client per question, so a Stop can be told apart from a dropped connection.
  const turnId = isUuid(body?.turnId) ? body.turnId : null;
  // Ids the composer resolved from its `@Name` chips. Bounded and re-checked against the
  // user's own rows in `loadAttachedPeople`, so a forged id reaches nothing.
  const contextContactIds = Array.isArray(body?.contextContactIds)
    ? body.contextContactIds.filter((id): id is string => typeof id === "string").slice(0, 10)
    : [];

  // The person's web-search choice: auto when absent or unrecognised (the question decides, below).
  const webChoice = parseWebChoice(body?.web);

  // Files attached to the question: names and the text already read from them. Counted,
  // cut to length and stripped of anything that is not one here, whatever the client sent.
  const sentAttachments = sanitizeAttachments(body?.attachments);

  // Editing or regenerating the last turn. `versionOf` names the answer being replaced; a
  // question means "edit the text", its absence means "regenerate" (same question again).
  const versionOfRaw = body?.versionOf as
    | { assistantMessageId?: unknown; question?: unknown; confirmDiscard?: unknown }
    | undefined;
  const versionAssistantId =
    typeof versionOfRaw?.assistantMessageId === "string" ? versionOfRaw.assistantMessageId : null;
  const confirmDiscard = versionOfRaw?.confirmDiscard === true;

  // What the person typed, checked before the version work below: that can already discard
  // later turns, and a refused edit must not cost them anything.
  const typed = versionAssistantId ? versionOfRaw?.question : body?.question;
  const typedQuestion = typeof typed === "string" ? typed.trim() : "";
  if (isChatQuestionTooLong(typedQuestion)) {
    return NextResponse.json({ error: CHAT_QUESTION_TOO_LONG_MESSAGE }, { status: 400 });
  }

  let question: string;
  let versionTarget: Awaited<ReturnType<typeof resolveVersionTarget>> | null = null;
  if (versionAssistantId) {
    if (!threadId) return NextResponse.json({ error: "No conversation to version" }, { status: 400 });
    const db = await getDb();
    try {
      // Editing an OLDER turn discards everything after it and then behaves exactly like
      // regenerating the (now) last turn — see `chat-versions.ts`. Requires confirmation
      // first: this is destructive, and the count is what the confirm dialog shows.
      const discard = await discardCountAfter(db, userId, threadId, versionAssistantId).catch(() => 0);
      if (discard > 0) {
        if (!confirmDiscard) {
          return NextResponse.json(
            { error: "confirm_discard", discardCount: discard },
            { status: 409 }
          );
        }
        await truncateAfter(db, userId, threadId, versionAssistantId);
      }
      versionTarget = await resolveVersionTarget(db, userId, threadId, versionAssistantId);
    } catch (err) {
      if (err instanceof NotLastTurnError) {
        return NextResponse.json({ error: err.message }, { status: 409 });
      }
      return NextResponse.json({ error: friendlyError(err, "That answer couldn’t be found") }, { status: 404 });
    }
    question = typedQuestion || versionTarget.priorUserRow.content;
  } else {
    question = typedQuestion;
  }
  if (!question) return NextResponse.json({ error: "Question is required" }, { status: 400 });

  // The turn outlives the connection. A new question on a saved thread keeps running when
  // the person switches tab, navigates away or reloads, and lands on the thread as if they
  // had stayed; the panel picks it up when the thread is reopened (`@/lib/chat-turn-resume`).
  // Only a Stop ends it, and the server learns of a Stop from the mark `stopChatTurn` sets,
  // polled once the connection is gone, since to the server a Stop and a closed tab are the
  // same abort. Without a thread there is nowhere to save it, and a version turn has no
  // turn id to mark: both still end with the connection, as every turn used to.
  const detached = Boolean(threadId && turnId && !versionTarget);
  const turnAbort = new AbortController();
  let clientGone = false;
  let turnFinished = false;
  let stopPoll: ReturnType<typeof setInterval> | undefined;
  const onClientGone = () => {
    if (clientGone || turnFinished) return;
    clientGone = true;
    if (!detached) {
      turnAbort.abort(request.signal.reason ?? new Error("client gone"));
      return;
    }
    stopPoll = setInterval(() => {
      void wasTurnStopped(userId, threadId, turnId)
        .catch(() => false)
        .then((stopped) => {
          if (stopped) turnAbort.abort(new Error("stopped"));
        });
    }, 1000);
  };
  if (request.signal.aborted) onClientGone();
  else request.signal.addEventListener("abort", onClientGone, { once: true });
  // Holds the function open until the turn is saved, however early the response ends.
  let finishTurn!: () => void;
  const turnDone = new Promise<void>((resolve) => (finishTurn = resolve));
  after(() => turnDone);

  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    cancel: onClientGone,
    async start(controller) {
      // Nobody to tell once the client is gone, and enqueueing then would throw.
      const send = (event: ChatStreamEvent) => {
        if (clientGone) return;
        try {
          controller.enqueue(encoder.encode(formatSse(event)));
        } catch {
          onClientGone();
        }
      };
      const steps = createStepEmitter((step) => send({ type: "step", step }));
      // Hoisted out of the try so the failure path can clear a question nothing answered.
      let persistedUserMessageId: string | null = null;
      try {
        // The account's AI access, resolved ONCE for the whole question from the row the
        // auth gate already read — the decider, query embedding, parse, rerank, writing
        // notes, answer and title all used to re-read `user_settings` for it.
        // Only the read is shared: every model call still mints its own grant, which is
        // where the managed allowance is checked. Undefined if the open fails, and then
        // each call resolves its own, exactly as before.
        const access: AiAccess | undefined = await resolveAiAccess(userId, { row: settings }).catch(
          () => undefined
        );
        // Web search is off unless the person said on or the question needs the web
        // (`@/lib/chat-web-decision`). The pause/provider check runs only when a search is
        // wanted, so an ordinary question pays nothing for it. Decided before retrieval, so
        // the page can say it is going deep at once rather than halfway through.
        const webWanted =
          webChoice === "on" || (webChoice === "auto" && classifyWebNeed(question).needs);
        const webTurn = decideWebForTurn({
          choice: webChoice,
          question,
          availability: webWanted ? await chatWebAvailability(access) : { ok: true },
        });
        // How hard to work on it: the person's choice, or on auto the question's.
        const deepTurn = decideDeepForTurn({ choice: parseDeepChoice(body?.mode), question, web: webTurn.on });
        const mode: ChatMode = deepTurn.on ? "deep" : "quick";
        const deepLine = deepStep(deepTurn);
        if (deepLine) steps.done("deep", deepLine);
        const webLine = webStep(webTurn);
        if (webLine) steps.done("web", webLine);

        // Retrieval runs INSIDE the stream so it can narrate itself. It used to be awaited
        // before the response existed, which meant the several seconds of query
        // understanding, hybrid search and reranking had no channel to report on and the
        // user watched one undifferentiated spinner. The cost of moving it is that a
        // retrieval failure now arrives as an `error` event rather than a 400, since the
        // status line is already gone — auth, rate limiting and validation stay above,
        // where they can still set a real status code.
        // A regenerate or an edit keeps the files of the question it replaces.
        const attachments =
          sentAttachments.length || !versionTarget ? sentAttachments : versionTarget.priorUserRow.attachments;
        const ctx = await prepareChatContext(userId, question, {
          threadId,
          focusContactId: contactId,
          // A version request keeps the version being replaced's own attachments when the
          // client did not send new ones (a plain regenerate never does).
          contextContactIds:
            contextContactIds.length || !versionTarget
              ? contextContactIds
              : versionTarget.priorUserRow.attachedContacts.map((p) => p.id),
          steps,
          excludeSlot: versionTarget?.slot ?? null,
          attachments,
          access,
          // Checked in `prepareChatContext`; anything unrecognized falls back to the stored zone.
          timeZone: typeof body?.timeZone === "string" ? body.timeZone : null,
        });
        if (threadId) {
          const db = await getDb();
          // A re-ask after a dropped connection replaces the copy that was kept unanswered.
          if (!versionTarget) await supersedeDanglingQuestion(userId, threadId, ctx.q).catch(() => {});
          const [userRow] = await db
            .insert(chatMessages)
            .values({
              threadId,
              userId,
              role: "user",
              content: ctx.q,
              // Resolved server-side rather than trusted from the client: these are the people
              // `loadAttachedPeople` actually found and put in front of the model, so the mark
              // on a reloaded thread describes what the answer was really given.
              attachedContacts: ctx.attachedPeople.map((p) => ({ id: p.id, name: p.name })),
              attachments: attachments.length ? attachments : null,
              clientTurnId: versionTarget ? null : turnId,
              ...(versionTarget
                ? { slot: versionTarget.slot, version: versionTarget.nextVersion, isActive: false }
                : {}),
            })
            .returning();
          persistedUserMessageId = userRow?.id ?? null;
          // A new question sorts its chat to the top now, so one left answering in the
          // background is not buried below the chat opened after it.
          if (!versionTarget) await touchThread(userId, threadId).catch(() => {});
        }

        // Name a NEW conversation from its first message. Started here, once retrieval is done,
        // so it runs alongside the answer stream — the answer takes far longer than the fast
        // model does, and the title is normally waiting by the time it lands. Only for a
        // thread with no title yet: a later turn must never rename the conversation.
        const titlePromise =
          threadId && !ctx.thread?.title ? generateChatTitle(userId, ctx.q, completeJsonOn(ctx.access), turnAbort.signal) : null;

        // What the answer's `::people` / `::list` blocks may show, before its first word, so
        // a block renders the moment its line arrives. `let`: a lookup mid-answer can find
        // someone, and the
        // blocks are resent so a `::people` line naming them renders and survives
        // `stripInvalidDirectives` below.
        let blocks = buildChatBlocks(ctx);
        send({ type: "blocks", blocks });

        // What the person sends while this answer is being written (`steerChatTurn`). Read
        // between lookup rounds; each note taken is confirmed with a step, which also puts it
        // in the saved trail. Only a turn with an id can be addressed.
        let steersTaken = 0;
        let finishNow = false;
        const steer =
          detached && threadId && turnId
            ? async () => {
                const notes = await readTurnSteers(userId, threadId, turnId);
                const fresh = notes.slice(steersTaken);
                steersTaken = notes.length;
                for (const note of fresh) {
                  const now = note.text === ANSWER_NOW;
                  if (now) finishNow = true;
                  steps.done("steer", {
                    id: `steer:${note.id}`,
                    ...(now ? { label: "You asked for a quick answer" } : { label: "You added", detail: note.text }),
                  });
                }
                return fresh.map((note) => note.text);
              }
            : undefined;

        steps.start("answer", mode === "deep" ? "Researching in depth" : "Writing the answer");
        // Secrets and fence markers are scrubbed from the LIVE stream, not only from what is
        // stored afterwards — see `createStreamRedactor`. (A scrub is recorded once the
        // stored copy is guarded, by `guardChatAnswer`; nothing is recorded here twice.)
        const redactor = createStreamRedactor();
        // Then the house bans on draft blocks (dashes, "!"), so the editor starts from clean text.
        const draftScrub = createDraftStreamScrubber();
        const deadlineSignal = AbortSignal.timeout(answerDeadlineMs(requestStartedAt, Date.now(), mode));
        const onDelta = (delta: string) => {
          const safe = draftScrub.push(redactor.push(delta));
          if (safe) send({ type: "answer", delta: safe });
        };
        const result = await traced(
          "chat.stream",
          () =>
            answerWithLookups(userId, ctx, {
              onDelta,
              requestStartedAt,
              signal: turnAbort.signal,
              deadlineSignal,
              steps,
              notePassages: ctx.notePassages ?? [],
              onEvidence: (all) => {
                if (Object.keys(all).length) send({ type: "evidence", items: all });
              },
              onPeopleAdded: () => {
                blocks = buildChatBlocks(ctx);
                send({ type: "blocks", blocks });
              },
              // Cards appear as the loop drafts them, not only once the answer is done.
              onProposed: (items) => send({ type: "actions", items }),
              steer,
              finishNow: () => finishNow,
              mode,
              web: webTurn.on,
              webNote: webTurn.blocked
                ? webTurn.blocked
                : webTurn.on
                  ? webTurn.source === "auto"
                    ? "auto-on"
                    : undefined
                  : webTurn.source === "auto"
                    ? "auto-off"
                    : undefined,
            }),
          { userId }
        );
        const tail = draftScrub.push(redactor.flush()) + draftScrub.flush();
        if (tail) send({ type: "answer", delta: tail });
        steps.done("answer", { label: "Wrote the answer" });

        // The prose has already streamed live, marker and all — this only decides what gets
        // PERSISTED and what the chips render from. `validIds` is every id the model was
        // actually shown (`result.evidence`'s keys), not just the ones it used, so a marker
        // for an id outside that set can only be an invented citation.
        const validIds = new Set(Object.keys(result.evidence));
        const { text: unblocked, strippedCount } = stripUnresolvedMarkers(result.answer, validIds);
        // The same for blocks: an id the server never offered, or a roster that was not
        // there, is dropped before anything is stored.
        // A draft block keeps a recipient only if the server offered that person (`to=`).
        const { text: cleanAnswer, removed: strayBlockIds } = stripInvalidDirectives(
          normalizeDraftBlocks(unblocked, new Set(Object.keys(blocks.people))),
          {
            people: new Set(Object.keys(blocks.people)),
            lists: new Set(Object.keys(blocks.lists)),
            // The cards below read their rows by id when drawn; these are the ids the prompt
            // showed, so an invented one is dropped like any other.
            meetings: new Set(ctx.calendar?.eventIds ?? []),
            reminders: new Set(ctx.reminderTitles?.keys() ?? []),
            companies: new Map(
              Object.entries(blocks.lists)
                .filter(([, l]) => l.kind === "company")
                .map(([key, l]) => [key, l.label])
            ),
          }
        );
        const cited = citedIds(cleanAnswer);
        const citedEvidence = Object.fromEntries(cited.map((id) => [id, result.evidence[id]]));

        const rawRecommendations = result.recommendations as ChatRecommendation[];
        const listed = ctx.filterRecommendations(rawRecommendations);
        // The people the answer placed as cards ARE its recommendations — stored as such, so a
        // reload re-renders them and the chat Gmail send (which only mails a recommended
        // contact) still works. Their line comes from the server, never the model; a draft is
        // written on demand from the card. Model-listed ones (recruiters) follow.
        const placed = peopleIdsIn(cleanAnswer);
        const placedSet = new Set(placed);
        const recommendations: ChatRecommendation[] = [
          ...placed.map((id) => ({
            contact_id: id,
            recruiter_id: null,
            name: blocks.people[id].name,
            reason: blocks.people[id].subtitle ?? "",
            suggested_action: "",
            draft_message: null,
          })),
          ...listed.filter((r) => !r.contact_id || !placedSet.has(r.contact_id)),
        ];
        // Only worth a step when it actually caught something — a filter that passed
        // everything through did no work the user needs to hear about.
        const dropped = (rawRecommendations?.length ?? 0) - listed.length;
        // One step for every check: they share the `verify` id, so separate `done`s would
        // leave only the last one standing.
        const caught = [
          strippedCount > 0 ? `Removed ${plural(strippedCount, "unsupported citation")}` : null,
          strayBlockIds > 0
            ? `Removed ${plural(strayBlockIds, "person or list", "people or lists")} not in your network`
            : null,
          dropped > 0 ? `Dropped ${plural(dropped, "suggestion")} not in your network` : null,
        ].filter((line): line is string => line !== null);
        if (caught.length > 0) steps.done("verify", { label: caught.join(" · ") });
        send({ type: "recommendations", items: recommendations });
        if (cited.length > 0) send({ type: "evidence", items: citedEvidence });

        // A JSON tail (recruiter recommendations) that did not parse used to mean zero cards
        // with no trace anywhere. The answer still stands; this only makes the loss visible.
        if (result.parseError) {
          reportError(new Error(scrubModelText(`chat answer JSON did not parse: ${result.parseError}`)), {
            where: "chat.stream.recommendations",
            userId,
            level: "warning",
          });
        }
        // Never executed here unless the person's auto-apply setting allowed it — otherwise only
        // stored, for a person to confirm from the transcript. Each came from a chat write the
        // loop called, already checked against the ids the turn saw (`@/lib/tools/chat-proposals`).
        const proposedActions: StoredProposedAction[] = result.proposals;
        if (proposedActions.length > 0) send({ type: "actions", items: proposedActions });

        // A beat for a title that is nearly there, never longer: if it is not ready the thread
        // is named the old way (the first message, cut short) rather than holding the answer.
        // Beside it, the place of the words each cited source was shown, so a chip opens those
        // words and not the start of the note. Nothing is saved without a thread.
        const [title, pinnedEvidence] = await Promise.all([
          settleWithin(titlePromise, TITLE_GRACE_MS),
          threadId ? settleWithin(pinCitations(userId, cleanAnswer, citedEvidence, result.shown), TITLE_GRACE_MS) : null,
        ]);
        // Once, for both the row and the `done` event, so a reload shows the chips this did.
        const followUps = deriveFollowUps({
          question: ctx.q,
          // A company or school only: a filter roster is named "People in fintech", which
          // reads as nonsense after "Who else do I know at".
          topRosterCompany: ctx.orgRosters.find((r) => r.kind !== "filter")?.name ?? null,
          firstOverdueName: ctx.attention?.overdue[0]?.name ?? null,
          // Never for prep: the search's top hit is not the meeting's person. Never a handle
          // ("calvintwong25").
          topContactName: ctx.route?.prep
            ? null
            : ([ctx.retrieved[0]?.preferredName || ctx.retrieved[0]?.fullName].find((n) => n && !isHandle(n)) ?? null),
        });
        // A Stop that landed since the last poll: its question is already gone, so nothing may
        // be saved under it.
        if (clientGone && detached && (await wasTurnStopped(userId, threadId, turnId).catch(() => false))) {
          turnAbort.abort(new Error("stopped"));
        }
        turnAbort.signal.throwIfAborted();
        // Persisted before `done` so the client learns the real message id and title. The
        // CLEANED text, not what streamed live — an invented citation was already visible
        // for that turn, but a reload should never show a dead `[e99]` nobody can resolve.
        // A turn that applied changes itself and then failed to save would leave them with no card
        // to undo from (`@/lib/chat-auto-apply`), so they are put back.
        const saved = await persistAssistantTurn(userId, threadId, ctx.thread?.title ?? null, ctx.q, {
          // Lists are stored as the table they rendered as, so a reload needs no block data;
          // people blocks stay as directives and re-render from `recommendations`.
          answer: expandLists(cleanAnswer, blocks.lists),
          recommendations,
          activity: steps.snapshot(),
          title,
          evidence: pinnedEvidence ?? citedEvidence,
          proposedActions,
          followUps,
          // Labelled on the text with its blocks still as directives, so a people or list
          // block counts as grounding — `expandLists` above has turned lists into tables.
          answerOutcome: labelAnswer(cleanAnswer, {
            citedCount: cited.length,
            recommendedCount: recommendations.length,
          }),
          version:
            versionTarget && persistedUserMessageId
              ? { slot: versionTarget.slot, version: versionTarget.nextVersion, userMessageId: persistedUserMessageId }
              : undefined,
          metrics: {
            durationMs: Date.now() - requestStartedAt,
            // The rounds that looked something up: all but the last, which writes the answer.
            toolRounds: Math.max(0, result.run.rounds - 1),
          },
        }).catch(async (err) => {
          await rollBackApplied(userId, proposedActions);
          throw err;
        });
        send({
          type: "done",
          messageId: saved.messageId,
          userMessageId: persistedUserMessageId,
          threadId,
          title: saved.title,
          version: versionTarget ? { slot: versionTarget.slot, version: versionTarget.nextVersion } : null,
          notice: ctx.searchNotice,
          followUps,
          retrieved: ctx.retrieved.map((c) => ({
            id: c.id,
            fullName: c.fullName,
            company: c.company,
            title: c.title,
            relevance: c.relevance,
          })),
        });
      } catch (err) {
        // The question was written before the model ran (it carries the attached people and,
        // on a regenerate, the slot). A failure or a Stop discards it: nothing answered it.
        // A dropped connection (a closed tab, a network blip) keeps it, so what the person
        // typed is still in the thread when they come back (audit L-25) — including a turn
        // that kept running without them and then failed: nobody is there to be handed the
        // question back. The server cannot tell a drop from a Stop by the abort alone, so a
        // Stop is marked by the client (`markTurnStopped`), which also covers a mark that
        // lands after this runs. A version turn always goes: its row is inactive and means
        // nothing on its own.
        const keep =
          (clientGone || turnAbort.signal.aborted) &&
          !versionTarget &&
          !(await wasTurnStopped(userId, threadId, turnId).catch(() => false));
        if (!keep) {
          await discardUnansweredQuestion(userId, threadId, persistedUserMessageId).catch(() => {});
          // A first message that never got an answer leaves the thread empty: remove it too
          // (a no-op when the thread has any message).
          await discardEmptyThread(userId, threadId).catch(() => {});
        }
        // Aborted on purpose (a Stop, or a turn that ends with its connection): not an error
        // of ours. A turn that failed with nobody watching is still counted and reported;
        // `send` drops the event.
        if (turnAbort.signal.aborted) return;
        // Counted for the failure rate: the thread and a machine code, never the message. Not
        // for a Stop (returned above) and not without a thread (nothing to key it to).
        trackChatAnswerFailed(userId, threadId, err);
        // The status line is already sent, so this reaches the client as an event. Report it:
        // a mid-stream failure used to leave no trace outside the person's screen.
        const failure = reportedFailure(err, TOAST_COPY.chatFailed, { where: "route.chat.stream", userId });
        send({ type: "error", message: failure.error, ref: failure.ref });
      } finally {
        turnFinished = true;
        clearInterval(stopPoll);
        finishTurn();
        try {
          controller.close();
        } catch {
          // Already closed by the runtime when the client disconnected.
        }
      }
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-store, no-transform",
      "X-Accel-Buffering": "no",
    },
  });
}
