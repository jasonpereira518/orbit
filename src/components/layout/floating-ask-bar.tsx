"use client";

import { peopleIdsIn, type ChatBlocks } from "@/lib/chat-directives";
import type { EvidenceSource } from "@/lib/chat-evidence";
import Link from "next/link";
import { IntentLink } from "@/components/ui/intent-link";
import dynamic from "next/dynamic";
import { usePathname } from "next/navigation";
import {
  memo,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  useTransition,
} from "react";
import { AnimatePresence, motion } from "motion/react";
import { DUR, EASE_HOUSE } from "@/lib/motion";
import { ArrowUp, CornerDownLeft, Loader2, Paperclip, RotateCcw, Search, Square, X } from "lucide-react";
import { toast } from "@/lib/toast";
import { friendlyError } from "@/lib/errors";
import { OPEN_ASK_BAR_EVENT, type OpenAskBarDetail } from "@/lib/ask-bar-events";
import { useFeedbackPanelState } from "@/lib/feedback-events";
import { AiKeyNotice } from "@/components/ai-key-notice";
import { useViewerPlan } from "@/components/viewer-plan";
import { aiDenialFromMessage, FREE_LOW_CREDITS } from "@/lib/ai-access-copy";
import type { AiAccessDenial } from "@/lib/managed-ai-policy";
import { getFreeCreditsLeft } from "@/actions/credits";
import { createChatThread, stopChatTurn } from "@/actions/chat";
import { streamChat } from "@/lib/chat-stream-client";
import {
  clearTurnInFlight,
  liveTurnCount,
  markThreadUnread,
  markTurnInFlight,
  MAX_LIVE_TURNS,
} from "@/lib/chat-turn-resume";
import {
  CHAT_ATTACH_ACCEPT,
  CHAT_ATTACHMENTS_MAX,
  type ChatAttachment,
} from "@/lib/chat-attachments";
import type { StoredProposedAction } from "@/lib/chat-proposed-actions";
import {
  createStreamSmoother,
  prefersReducedMotionNow,
  type StreamSmoother,
} from "@/lib/stream-smoother";
import type { ChatStep, ChatStreamEvent } from "@/lib/chat-stream-protocol";
import type { ChatRecommendation } from "@/db/schema";
import { ChatActivity } from "@/components/chat/chat-activity";
import { notifyAnswerLanded } from "@/lib/chat-answer-notify";
import { OrbitMark } from "@/components/chat/orbit-mark";
import { useChatSuggestions } from "@/components/chat/use-chat-suggestions";
import { CONTACT_PAGE_SUGGESTIONS, type ChatSuggestion } from "@/lib/chat-suggestions";
import { CHAT_QUESTION_MAX_CHARS } from "@/lib/chat-question";
import { getAskBarContact } from "@/actions/contacts";
import { searchDashboardContacts } from "@/actions/search";
import { createReminder } from "@/actions/reminders";
import { ContactAvatar } from "@/components/contacts/contact-avatar";
import { Button } from "@/components/ui/button";
import type { KeywordSearchHit } from "@/lib/keyword-search";
import { companyBrandText } from "@/lib/company-brand";
import { cn } from "@/lib/utils";
import { TOAST_COPY } from "@/lib/toast-copy";
import { usePrefersReducedMotion } from "@/lib/use-prefers-reduced-motion";
import { useCornerClearanceBesideBar } from "@/lib/corner-clearance";

/**
 * Split out of the shell's chunk.
 *
 * `ChatMarkdown` pulls react-markdown — micromark plus the mdast/hast pipeline, ~30-40KB
 * gzipped — and only ever renders an answer that exists *after* the user has asked
 * something. `AppShell` mounts this bar on nearly every route, so importing it statically
 * put that parser in the first load of /dashboard, /contacts, /graph and /reminders to
 * render nothing. `preloadChatMarkdown` runs when the bar opens, so the chunk is already
 * in flight long before an answer comes back and there is no gap to paint around.
 */
const ChatMarkdown = dynamic(
  () => import("@/components/chat/chat-markdown").then((m) => m.ChatMarkdown),
  { loading: () => null }
);

function preloadChatMarkdown() {
  void import("@/components/chat/chat-markdown");
}

/** Only an answer that proposes something draws these, so they stay out of the bar's chunk. */
const ProposedActionsList = dynamic(
  () => import("@/components/chat/proposed-actions").then((m) => m.ProposedActionsList),
  { loading: () => null }
);

/** A file in the bar: being read, read and ready to send, or unreadable. */
type FileChip = {
  id: string;
  name: string;
  status: "reading" | "ready" | "failed";
  attachment?: ChatAttachment;
  error?: string;
};

type RetrievedContact = Extract<ChatStreamEvent, { type: "done" }>["retrieved"];

type AskBarContact = NonNullable<Awaited<ReturnType<typeof getAskBarContact>>>;

type UserMessage = {
  id: string;
  role: "user";
  content: string;
};

type AssistantMessage = {
  id: string;
  role: "assistant";
  answer: string;
  recommendations: ChatRecommendation[];
  retrieved: RetrievedContact;
  /** True while the answer is still arriving from `/api/chat`. */
  streaming?: boolean;
  /** The stages the server reported, so this bar narrates the same work `/chat` does. */
  steps?: ChatStep[];
  /** What the answer's `::list` and `::people` blocks show. */
  blocks?: ChatBlocks;
  /** The answer's citations, so `[eN]` render as source chips rather than raw text. */
  evidence?: Record<string, EvidenceSource>;
  /** The saved row, once `done` names it — a source chip needs it to fetch its snippet. */
  messageId?: string | null;
  /** Actions the answer proposed; their buttons wait for `messageId`. */
  proposedActions?: StoredProposedAction[];
  /** Stop was pressed: what arrived stays, but the server saved none of it. */
  stopped?: boolean;
};

type ThreadMessage = UserMessage | AssistantMessage;

const CONTACT_PATH_RE =
  /^\/contacts\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;

/**
 * Only the contact-scoped set is hardcoded here now.
 *
 * The general ones were a verbatim copy of the chat panel's, which is how they drifted from
 * what the pipeline could actually answer. They come from `useChatSuggestions` instead —
 * the same personalised row `/chat` shows, rendered as pills because this popover is too
 * narrow for a card. On a contact's page these still win: the pathname is a stronger signal
 * about what you are asking than anything a general rule could infer.
 */
/** How many fit the bar's panel without crowding out the search results below. */
const ASK_BAR_SUGGESTIONS = 4;

/** The pill's width at rest, and once it is in use. */
const ASK_BAR_REST_W = 288;
const ASK_BAR_OPEN_W = 448;

function newId() {
  return `${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
}

function contactIdFromPath(pathname: string): string | null {
  const match = CONTACT_PATH_RE.exec(pathname);
  return match?.[1] ?? null;
}

export function FloatingAskBar() {
  /**
   * Out of the way while a feedback screenshot is being taken or cropped.
   *
   * Two reasons, and the store's `"capturing"` covers both because it spans the widget's
   * capture AND selection phases. `getDisplayMedia` photographs the composited output, so
   * this bar would otherwise be baked into the picture of the very page being reported on.
   * And the crop overlay leaves a clear band along the bottom for its own toolbar, which is
   * exactly where this sits — so it showed through underneath it.
   *
   * `null`, not the `visible` slide-out below: that animates over `DUR.slow`, and the frame
   * is grabbed a tick after the phase changes. A bar halfway through leaving is still in
   * the photograph. Same reasoning as `FeedbackTrigger`.
   */
  const feedbackState = useFeedbackPanelState();
  const pathname = usePathname();
  const pathContactId = contactIdFromPath(pathname);

  const inputId = useId();
  const wrapRef = useRef<HTMLDivElement>(null);
  /** The pill itself: what the corner's cards must stay clear of. */
  const pillRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const debounceRef = useRef<number | null>(null);
  /** The same id as state, for the "Open in Chat" link — the ref is what async sends read. */
  const [chatThreadId, setChatThreadId] = useState<string | null>(null);
  const threadEndRef = useRef<HTMLDivElement>(null);
  const chatThreadIdRef = useRef<string | null>(null);

  const [open, setOpen] = useState(false);
  const { aiReason, plan } = useViewerPlan();
  const [askDenial, setAskDenial] = useState<AiAccessDenial | null>(null);
  const [creditsLeft, setCreditsLeft] = useState<number | null>(null);
  const denial = askDenial ?? aiReason;

  useEffect(() => {
    // Only Free shows the count; server actions serialize per tab, so skip the call elsewhere.
    if (!open || plan !== "free") return;
    let live = true;
    getFreeCreditsLeft().then(
      (n) => {
        if (live) setCreditsLeft(n);
      },
      () => {}
    );
    return () => {
      live = false;
    };
  }, [open, plan]);
  const [hidden, setHidden] = useState(false);
  const [query, setQuery] = useState("");
  const [hits, setHits] = useState<KeywordSearchHit[]>([]);
  const [messages, setMessages] = useState<ThreadMessage[]>([]);
  /** Files attached to the next question (read to text before it goes). */
  const [fileChips, setFileChips] = useState<FileChip[]>([]);
  const fileCount = fileChips.length;
  const [lastUserQuery, setLastUserQuery] = useState("");
  const [searchPending, startSearch] = useTransition();
  // Plain state, not a transition: streamed tokens must render as they arrive, and
  // updates inside `startTransition` are deferred until the async work settles.
  const [chatPending, setChatPending] = useState(false);
  // One follow-up typed while an answer is being written; it goes out when that answer
  // lands. The chat page keeps a longer queue and can steer (`@/lib/chat-queue`).
  const [queuedNext, setQueuedNext] = useState<string | null>(null);
  const landedRef = useRef(false);
  // The "searching" bubble makes sense until the first token; after that the answer
  // itself is the progress indicator.
  const awaitingFirstToken =
    chatPending && !messages.some((m) => m.role === "assistant" && m.streaming);
  const reduceMotion = usePrefersReducedMotion();

  const [profileContact, setProfileContact] = useState<AskBarContact | null>(
    null
  );
  const [chipDismissed, setChipDismissed] = useState(false);

  // Warm the markdown chunk as soon as the bar opens, so it is resolved well before the
  // first answer returns from the model.
  useEffect(() => {
    if (open) preloadChatMarkdown();
  }, [open]);

  const personContextActive =
    Boolean(pathContactId) && Boolean(profileContact) && !chipDismissed;
  const activeContactId = personContextActive ? profileContact!.id : null;
  const activeContactName = personContextActive
    ? profileContact!.displayName
    : null;

  useEffect(() => {
    setChipDismissed(false);
    setProfileContact(null);

    if (!pathContactId) return;

    let cancelled = false;
    void getAskBarContact(pathContactId).then((contact) => {
      if (!cancelled) setProfileContact(contact);
    });

    return () => {
      cancelled = true;
    };
  }, [pathContactId]);

  const stayVisibleWhileWaiting = chatPending;

  const focusBar = useCallback(() => {
    setHidden(false);
    setOpen(true);
    requestAnimationFrame(() => {
      inputRef.current?.focus();
    });
  }, []);

  useEffect(() => {
    function onKey(e: globalThis.KeyboardEvent) {
      // ⌘J, not ⌘K: ⌘K opens the command palette, which can also hand a typed question
      // straight to this bar — so the old shortcut still gets here, one Enter later.
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "j") {
        e.preventDefault();
        focusBar();
      }
      if (e.key === "Escape" && open) {
        e.preventDefault();
        setOpen(false);
        inputRef.current?.blur();
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [focusBar, open]);

  // Read through a ref so the listener below is registered once, not re-bound every time
  // `sendQuestion`'s identity changes with a pending reply.
  const sendQuestionRef = useRef<(q: string) => void>(() => {});
  // The reveal buffer for the answer in flight, so unmounting stops it drawing.
  const smootherRef = useRef<StreamSmoother | null>(null);
  useEffect(() => () => smootherRef.current?.cancel(), []);

  useEffect(() => {
    function onOpenRequest(e: Event) {
      focusBar();
      const question = (e as CustomEvent<OpenAskBarDetail | null>).detail?.question?.trim();
      if (question) sendQuestionRef.current(question);
    }
    window.addEventListener(OPEN_ASK_BAR_EVENT, onOpenRequest);
    return () => window.removeEventListener(OPEN_ASK_BAR_EVENT, onOpenRequest);
  }, [focusBar]);

  const chatPendingRef = useRef(chatPending);
  chatPendingRef.current = chatPending;
  const lastScrollMetaRef = useRef<{ target: EventTarget | null; y: number }>({
    target: null,
    y: 0,
  });

  useEffect(() => {
    function scrollYFromEvent(e: Event): number | null {
      const t = e.target;
      if (
        t === document ||
        t === document.documentElement ||
        t === document.body
      ) {
        return window.scrollY;
      }
      // Only the page itself (the app scrolls #app-main-scroll). Any other scroller —
      // sidebar nav, dialogs, lists, chat threads, the bar's own panel — is not page scroll.
      if (t instanceof HTMLElement && t.id === "app-main-scroll") {
        return t.scrollTop;
      }
      return null;
    }

    function onScroll(e: Event) {
      const y = scrollYFromEvent(e);
      if (y === null) return;

      const meta = lastScrollMetaRef.current;
      const delta =
        meta.target === e.target ? y - meta.y : 0;
      lastScrollMetaRef.current = { target: e.target, y };

      if (Math.abs(delta) < 6) return;

      // Stay visible near the top of the page, or while a reply is in flight
      if (y < 24 || chatPendingRef.current) {
        setHidden(false);
        return;
      }

      if (delta > 0) {
        setHidden(true);
        setOpen(false);
        inputRef.current?.blur();
      } else {
        setHidden(false);
      }
    }

    document.addEventListener("scroll", onScroll, {
      passive: true,
      capture: true,
    });
    return () =>
      document.removeEventListener("scroll", onScroll, { capture: true });
  }, []);

  useEffect(() => {
    function onPointer(e: MouseEvent) {
      if (!wrapRef.current?.contains(e.target as Node)) {
        if (!query.trim() && messages.length === 0 && fileCount === 0) setOpen(false);
      }
    }
    document.addEventListener("mousedown", onPointer);
    return () => document.removeEventListener("mousedown", onPointer);
  }, [query, messages.length, fileCount]);

  useEffect(() => {
    if (open) {
      threadEndRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
    }
  }, [messages, chatPending, open]);

  function runLiveSearch(value: string) {
    if (debounceRef.current) window.clearTimeout(debounceRef.current);
    debounceRef.current = window.setTimeout(() => {
      startSearch(async () => {
        const q = value.trim();
        if (!q || messages.length > 0) {
          setHits([]);
          return;
        }
        const next = await searchDashboardContacts(q);
        setHits(next);
      });
    }, 180);
  }

  function fillMostRecentUserMessage() {
    const fromThread = [...messages]
      .reverse()
      .find((m): m is UserMessage => m.role === "user");
    const content = fromThread?.content || lastUserQuery;
    if (!content) return false;
    setQuery(content);
    setOpen(true);
    requestAnimationFrame(() => {
      const el = inputRef.current;
      if (!el) return;
      el.focus();
      el.setSelectionRange(content.length, content.length);
    });
    return true;
  }

  /**
   * Which conversation the bar is showing. "Start over" begins a new one while an answer may
   * still be running: that answer carries on (the server detaches a turn with a `turnId`),
   * but none of its callbacks may touch the new conversation, so each send checks this first.
   */
  const viewSeqRef = useRef(0);
  /** The answer on screen, for Stop. */
  const abortRef = useRef<AbortController | null>(null);
  const turnRef = useRef<{ threadId: string; turnId: string } | null>(null);

  const fileReadsRef = useRef(new Map<string, AbortController>());
  const fileInputRef = useRef<HTMLInputElement>(null);
  const addFiles = useCallback(
    (files: readonly File[]) => {
      if (!files.length) return;
      const room = Math.max(0, CHAT_ATTACHMENTS_MAX - fileCount);
      if (files.length > room) toast.message(`You can attach up to ${CHAT_ATTACHMENTS_MAX} files to a question`);
      const fresh = files.slice(0, room).map((file) => ({
        file,
        chip: { id: crypto.randomUUID(), name: file.name || "Pasted image", status: "reading" } satisfies FileChip,
      }));
      if (!fresh.length) return;
      setOpen(true);
      setFileChips((prev) => [...prev, ...fresh.map((f) => f.chip)]);
      for (const { chip, file } of fresh) {
        const controller = new AbortController();
        fileReadsRef.current.set(chip.id, controller);
        // Loaded on first use: the PDF and photo reader is Capture's, far too heavy for a bar
        // mounted on nearly every page.
        void import("@/lib/chat-attach-client")
          .then((m) => m.readAttachment(file, controller.signal))
          .catch(() => ({ ok: false as const, error: `Couldn’t read ${file.name} — try again?` }))
          .then((res) => {
            fileReadsRef.current.delete(chip.id);
            if (!res.ok && "aborted" in res && res.aborted) return;
            setFileChips((prev) =>
              prev.map((c) =>
                c.id !== chip.id
                  ? c
                  : res.ok
                    ? { ...c, status: "ready", attachment: res.attachment }
                    : { ...c, status: "failed", error: res.error }
              )
            );
          });
      }
    },
    [fileCount]
  );
  const removeFile = useCallback((id: string) => {
    fileReadsRef.current.get(id)?.abort();
    fileReadsRef.current.delete(id);
    setFileChips((prev) => prev.filter((c) => c.id !== id));
  }, []);
  const filesReading = fileChips.some((c) => c.status === "reading");

  const sendQuestion = useCallback(
    (raw: string, opts?: { contextContactIds?: readonly string[] }) => {
      const q = raw.trim();
      if (!q || chatPending || filesReading) return;
      if (liveTurnCount() >= MAX_LIVE_TURNS) {
        toast.message(`${MAX_LIVE_TURNS} answers are already being written — wait for one, or stop one`);
        return;
      }

      const seq = viewSeqRef.current;
      const here = () => viewSeqRef.current === seq;
      const sentChips = fileChips;
      const attachments = fileChips.flatMap((c) => (c.status === "ready" && c.attachment ? [c.attachment] : []));
      setFileChips([]);
      landedRef.current = false;
      // A new question starts clean: a refusal from an earlier one must not sit over this
      // answer. A fresh refusal sets it again in onError.
      setAskDenial(null);
      setLastUserQuery(q);
      const userMsg: UserMessage = {
        id: newId(),
        role: "user",
        content: q,
      };
      setMessages((prev) => [...prev, userMsg]);
      setQuery("");
      setHits([]);
      setOpen(true);

      const contactId = activeContactId;
      const assistantId = newId();
      setChatPending(true);
      void (async () => {
        let threadId = chatThreadIdRef.current;
        if (!threadId) {
          try {
            threadId = (await createChatThread()).id;
          } catch (err) {
            // Creating a thread only inserts a row — it never needs an AI key, so the key
            // message was the wrong fallback here.
            if (!here()) return;
            toast.error(friendlyError(err, TOAST_COPY.chatStartFailed));
            setMessages((prev) => prev.filter((m) => m.id !== userMsg.id));
            setQuery(q);
            setFileChips((prev) => (prev.length ? prev : sentChips));
            setChatPending(false);
            return;
          }
          // Not if the person started over meanwhile: this chat is theirs to find in /chat.
          if (here()) {
            chatThreadIdRef.current = threadId;
            setChatThreadId(threadId);
          }
        }
        const activeId = threadId;

        let placed = false;
        // A conversation the person has moved on from gets nothing drawn into it.
        const patch = (fn: (m: AssistantMessage) => AssistantMessage) => {
          if (!here()) return;
          setMessages((prev) =>
            prev.map((m) => (m.id === assistantId && m.role === "assistant" ? fn(m) : m))
          );
        };
        const ensurePlaceholder = () => {
          if (placed || !here()) return;
          placed = true;
          setMessages((prev) => [
            ...prev,
            {
              id: assistantId,
              role: "assistant",
              answer: "",
              recommendations: [],
              retrieved: [],
              streaming: true,
            },
          ]);
        };

        // Same frame-at-a-time reveal as the chat page; every path that ends the answer flushes it.
        const smoother = createStreamSmoother(
          (chunk) => {
            ensurePlaceholder();
            patch((m) => ({ ...m, answer: m.answer + chunk }));
          },
          { reduced: prefersReducedMotionNow() }
        );
        const controller = new AbortController();
        const turnId = crypto.randomUUID();
        if (here()) {
          smootherRef.current = smoother;
          abortRef.current = controller;
          turnRef.current = { threadId: activeId, turnId };
        }
        // The chat page's running dot, and its Stop if the person opens this chat there.
        markTurnInFlight(activeId, { startedAt: Date.now(), turnId, controller });

        await streamChat(
          {
            question: q,
            threadId: activeId,
            turnId,
            attachments: attachments.length ? attachments : undefined,
            contactId: contactId ?? undefined,
            // A suggestion card names someone without an `@` token, so its id rides along
            // here — that is what routes the question through `loadAttachedPeople` and puts
            // the real timeline in front of the model.
            contextContactIds: opts?.contextContactIds
              ? [...opts.contextContactIds]
              : undefined,
          },
          {
            onAnswer: (delta) => smoother.push(delta),
            onRecommendations: (items) => {
              smoother.flush();
              ensurePlaceholder();
              patch((m) => ({ ...m, recommendations: items }));
            },
            onStep: (step) => {
              ensurePlaceholder();
              patch((m) => {
                const steps = m.steps ?? [];
                const at = steps.findIndex((s) => s.id === step.id);
                if (at === -1) return { ...m, steps: [...steps, step] };
                const next = steps.slice();
                next[at] = step;
                return { ...m, steps: next };
              });
            },
            onBlocks: (blocks) => {
              ensurePlaceholder();
              patch((m) => ({ ...m, blocks }));
            },
            onEvidence: (items) => {
              ensurePlaceholder();
              patch((m) => ({ ...m, evidence: items }));
            },
            onActions: (items) => {
              ensurePlaceholder();
              patch((m) => ({ ...m, proposedActions: items }));
            },
            onDone: (info) => {
              smoother.flush();
              if (here()) landedRef.current = true;
              // Landed after the person started over: its chat in /chat gets the unread dot.
              else markThreadUnread(activeId);
              ensurePlaceholder();
              patch((m) => ({ ...m, retrieved: info.retrieved, messageId: info.messageId, streaming: false }));
              if (info.notice && here()) toast.message(info.notice);
              notifyAnswerLanded({ threadId: activeId, messageId: info.messageId, title: info.title });
            },
            onError: (message) => {
              // A Stop is the person's own doing; the bubble says so below.
              if (controller.signal.aborted) return;
              smoother.cancel();
              if (!here()) {
                toast.error(`A chat in the background didn’t finish: ${message}`);
                return;
              }
              const d = aiDenialFromMessage(message);
              if (d) setAskDenial(d);
              else toast.error(message);
              setMessages((prev) => prev.filter((m) => m.id !== userMsg.id && m.id !== assistantId));
              // Not over a follow-up typed in the meantime.
              setQuery((cur) => (cur.trim() ? cur : q));
              setFileChips((prev) => (prev.length ? prev : sentChips));
            },
          },
          controller.signal
        );
        smoother.flush();
        if (smootherRef.current === smoother) smootherRef.current = null;
        clearTurnInFlight(activeId, turnId);
        // The answer may have spent a credit. Same guard as the read on open.
        if (plan === "free") getFreeCreditsLeft().then(setCreditsLeft, () => {});
        if (!here()) return;
        if (controller.signal.aborted) {
          ensurePlaceholder();
          patch((m) => ({ ...m, streaming: false, stopped: true }));
        }
        abortRef.current = null;
        if (turnRef.current?.turnId === turnId) turnRef.current = null;
        setChatPending(false);
      })();
    },
    [activeContactId, chatPending, fileChips, filesReading, plan]
  );

  /**
   * Cut the answer short. The abort alone reads as a dropped connection, which keeps the
   * question on the server; `stopChatTurn` says it was on purpose, so nothing is saved.
   */
  const stopAnswer = useCallback(() => {
    const turn = turnRef.current;
    turnRef.current = null;
    abortRef.current?.abort();
    if (turn) void stopChatTurn(turn.threadId, turn.turnId).catch(() => {});
  }, []);

  const settleAction = useCallback((assistantId: string, actionId: string, next: StoredProposedAction) => {
    setMessages((prev) =>
      prev.map((m) =>
        m.id === assistantId && m.role === "assistant"
          ? { ...m, proposedActions: m.proposedActions?.map((a) => (a.id === actionId ? next : a)) }
          : m
      )
    );
  }, []);
  // The queued follow-up goes out once the answer before it has landed; a failed answer
  // leaves it waiting under the bar.
  useEffect(() => {
    if (chatPending || !queuedNext || !landedRef.current) return;
    setQueuedNext(null);
    sendQuestion(queuedNext);
  }, [chatPending, queuedNext, sendQuestion]);
  useEffect(() => {
    sendQuestionRef.current = (q) => sendQuestion(q);
  }, [sendQuestion]);

  /** A new conversation. An answer still running keeps going and lands in its own chat. */
  function clearThread() {
    viewSeqRef.current += 1;
    abortRef.current = null;
    turnRef.current = null;
    smootherRef.current = null;
    setChatPending(false);
    for (const read of fileReadsRef.current.values()) read.abort();
    fileReadsRef.current.clear();
    setFileChips([]);
    setMessages([]);
    setQueuedNext(null);
    setQuery("");
    setHits([]);
    setAskDenial(null);
    chatThreadIdRef.current = null;
    setChatThreadId(null);
  }

  const showPanel = open;
  const visible = !hidden || stayVisibleWhileWaiting;
  // Where the pill and the bottom-right corner (job cards, toasts) would meet — a narrow
  // screen, or an open window pushing the corner left — the corner rises above the pill.
  // Measured against the pill's widest and kept while the bar hides on scroll, so on a
  // desktop neither opening it nor scrolling moves the corner. On a phone the bar is not
  // there at all until it is opened, so opening it does raise the corner, which then
  // drops back when it closes.
  useCornerClearanceBesideBar(wrapRef, pillRef, ASK_BAR_OPEN_W, feedbackState !== "capturing");
  // Fetched only once the bar is open: it is mounted on nearly every route, and a closed
  // bar has no business issuing a query. Shares a module-level cache with /chat.
  const personalised = useChatSuggestions(open && !personContextActive);
  // Shaped as suggestions so one component renders both sets. `kind` is "generic" because
  // that is what these are — fixed strings, not a rule's output — and nothing here reads it
  // beyond picking an icon the pill variant does not draw.
  const profileChips: ChatSuggestion[] = useMemo(
    () =>
      CONTACT_PAGE_SUGGESTIONS.map((question, i) => ({
        id: `profile:${i}`,
        kind: "generic" as const,
        question,
        basis: "",
        contactIds: [],
        interactionType: null,
        rank: 10,
      })),
    [],
  );
  // Capped: this popover is `w-80` inside a 48vh scroller, and six long questions wrapped
  // to five lines of pills, which pushed the results below the fold.
  const suggestionChips = (
    personContextActive && open ? profileChips : (personalised ?? [])
  ).slice(0, ASK_BAR_SUGGESTIONS);
  const placeholder =
    personContextActive && open && activeContactName
      ? `Ask about ${activeContactName}…`
      : "Ask your network…";

  // Nothing asked, typed or found yet: the panel is an invitation, so it gets a real heading.
  const idleIntro =
    messages.length === 0 && !chatPending && !searchPending && hits.length === 0 && !query.trim();

  // After every hook, before the tree — see the note on `feedbackState` above.
  if (feedbackState === "capturing") return null;

  return (
    <motion.div
      ref={wrapRef}
      initial={false}
      animate={
        visible
          ? { y: 0, opacity: 1 }
          : { y: 72, opacity: 0 }
      }
      transition={{ duration: DUR.slow, ease: EASE_HOUSE }}
      className={cn(
        "pointer-events-none fixed inset-x-0 z-50 justify-center px-4",
        // Centred on the page, not the screen, while the feedback dock has the right edge.
        "md:right-(--orbit-dock-w) md:transition-[right] md:duration-slow md:ease-house",
        // On mobile the bar is intrusive if left permanently floating above
        // the bottom nav — keep it fully out of the layout there until the
        // "Ask your network" item in the More sheet opens it. Desktop keeps
        // the persistent collapsed pill.
        open ? "flex" : "hidden md:flex",
        "bottom-[calc(var(--orbit-bottom-nav)+2.25rem)] md:bottom-5",
        !visible && "pointer-events-none"
      )}
      // `inert`, not `aria-hidden`: hidden on scroll, the bar's input and buttons stayed in
      // the tab order while gone from the accessibility tree. Inert takes them out of both.
      inert={!visible}
      // A landmark of its own, outside <main>, so it is reachable from the landmarks list.
      role="search"
      aria-label="Ask your network"
    >
      {/* A slim pill at rest that opens out to full width once it is in use. A spring, not a
          CSS transition: it picks up from wherever it is when a click lands mid-animation. */}
      <motion.div
        initial={false}
        animate={{ maxWidth: open || query ? ASK_BAR_OPEN_W : ASK_BAR_REST_W }}
        transition={
          reduceMotion ? { duration: 0 } : { type: "spring", stiffness: 320, damping: 36, mass: 0.8 }
        }
        className={cn(
          "flex w-full flex-col gap-2",
          visible ? "pointer-events-auto" : "pointer-events-none"
        )}
      >
        <AnimatePresence>
          {showPanel && (
            <motion.div
              key="panel"
              initial={{ opacity: 0, y: 12, scale: 0.98 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: 8, scale: 0.98 }}
              transition={{ duration: DUR.base, ease: EASE_HOUSE }}
              className="overflow-hidden rounded-3xl border border-border/60 bg-card/95 shadow-2xl shadow-black/[0.08] backdrop-blur-md"
            >
              <div
                className={cn(
                  "flex items-center justify-between pr-2 pl-4",
                  idleIntro ? "pt-2.5 pb-0.5" : "py-2"
                )}
              >
                <p
                  className={cn(
                    idleIntro
                      ? "font-display text-sm font-medium text-ink"
                      : "text-xs text-muted-foreground"
                  )}
                >
                  {messages.length > 0
                    ? personContextActive && activeContactName
                      ? `About ${activeContactName}`
                      : "Your network"
                    : searchPending
                      ? "Looking…"
                      : hits.length > 0
                        ? `${hits.length} ${hits.length === 1 ? "person matches" : "people match"}`
                        : personContextActive && activeContactName
                          ? `Ask about ${activeContactName}`
                          : "Ask your network"}
                </p>
                <div className="flex items-center gap-0.5">
                  {/* Mid-answer too: the turn runs on without the bar, and /chat shows it writing. */}
                  {chatThreadId && messages.length > 0 && (
                    <Link
                      href={`/chat?thread=${chatThreadId}`}
                      onClick={() => setOpen(false)}
                      className="inline-flex h-7 items-center rounded-full px-2.5 text-xs text-muted-foreground hover:bg-muted hover:text-ink"
                    >
                      Open in Chat
                    </Link>
                  )}
                  {messages.length > 0 && (
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      className="h-7 rounded-full px-2.5 text-xs text-muted-foreground"
                      onClick={clearThread}
                    >
                      <RotateCcw className="mr-1 size-3" />
                      Start over
                    </Button>
                  )}
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-xs"
                    className="rounded-full text-muted-foreground"
                    aria-label="Close"
                    onClick={() => setOpen(false)}
                  >
                    <X className="size-3.5" />
                  </Button>
                </div>
              </div>

              {denial && (
                <div className="px-3 pb-2">
                  <AiKeyNotice feature="chat" reason={denial} compact />
                </div>
              )}

              <div className="max-h-[min(56dvh,30rem)] overflow-y-auto">
                {messages.length === 0 && !chatPending && hits.length === 0 && (
                  <div className="px-2 pb-2">
                    {query.trim() ? (
                      <p className="px-2 pt-1 pb-2 text-sm text-muted-foreground">
                        {searchPending ? (
                          "Looking…"
                        ) : (
                          <>
                            Nobody by that name. Press{" "}
                            <kbd className="inline-flex h-5 items-center rounded-md border border-border/60 bg-background px-1 align-middle">
                              <CornerDownLeft className="size-3" aria-hidden />
                              <span className="sr-only">Enter</span>
                            </kbd>{" "}
                            to ask instead.
                          </>
                        )}
                      </p>
                    ) : (
                      <>
                        <p className="px-2 pb-2 text-xs text-muted-foreground">
                          {personContextActive && activeContactName
                            ? `What would you like to know about ${activeContactName}?`
                            : "Ask anything about people, companies, or follow-ups in your network."}
                        </p>
                        {suggestionChips.length > 0 && (
                          <ul aria-label="Suggested questions" className="flex flex-col gap-1.5">
                            {suggestionChips.map((s) => (
                              <li key={s.id} className="flex">
                                <button
                                  type="button"
                                  disabled={chatPending}
                                  onClick={() =>
                                    sendQuestion(s.question, {
                                      contextContactIds: s.contactIds.length ? s.contactIds : undefined,
                                    })
                                  }
                                  className="group flex w-full flex-col rounded-xl border border-border/60 bg-background/70 px-3 py-2 text-left shadow-xs transition-[border-color,background-color,transform] duration-150 hover:-translate-y-px hover:border-primary/30 hover:bg-primary/[0.04] focus-visible:border-primary/40 focus-visible:ring-[3px] focus-visible:ring-primary/15 focus-visible:outline-none active:translate-y-0 disabled:opacity-50 motion-reduce:hover:translate-y-0 dark:bg-background/40 dark:hover:bg-primary/[0.08]"
                                >
                                  <span className="flex items-start gap-2">
                                    <span className="min-w-0 flex-1 truncate text-[13px] leading-snug text-ink">
                                      <BrandedQuestion question={s.question} company={s.company} />
                                    </span>
                                    <ArrowUp
                                      className="mt-0.5 size-3.5 shrink-0 text-muted-foreground opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100"
                                      aria-hidden
                                    />
                                  </span>
                                  {/* The why, only on hover or focus — at rest the cards are just questions.
                                      Grid rows animate the height without measuring it. */}
                                  {s.basis && (
                                    <span className="grid grid-rows-[0fr] opacity-0 transition-[grid-template-rows,opacity] duration-500 ease-[cubic-bezier(0.22,1,0.36,1)] group-hover:grid-rows-[1fr] group-hover:opacity-100 group-focus-visible:grid-rows-[1fr] group-focus-visible:opacity-100 motion-reduce:transition-none">
                                      <span className="block min-h-0 overflow-hidden">
                                        <span className="block pt-1 text-xs leading-relaxed text-muted-foreground">
                                          {s.basis}
                                        </span>
                                      </span>
                                    </span>
                                  )}
                                </button>
                              </li>
                            ))}
                          </ul>
                        )}
                      </>
                    )}
                  </div>
                )}

                {messages.length === 0 && hits.length > 0 && (
                  <ul className="px-2 pb-2">
                    {hits.map((hit) => (
                      <li key={hit.id}>
                        <IntentLink
                          href={`/contacts/${hit.id}`}
                          className="block rounded-xl px-2 py-2 transition-colors hover:bg-primary/[0.06] dark:hover:bg-primary/[0.1]"
                          onClick={() => setOpen(false)}
                        >
                          <div className="min-w-0">
                            <p className="truncate text-sm font-medium text-ink">
                              {hit.preferredName || hit.fullName}
                              {(hit.title || hit.company) && (
                                <span className="font-normal text-muted-foreground">
                                  {" · "}
                                  {hit.title}
                                  {hit.title && hit.company && ", "}
                                  {hit.company && (
                                    <span
                                      className={companyBrandText(hit.company)?.className}
                                      style={companyBrandText(hit.company)?.style}
                                    >
                                      <bdi>{hit.company}</bdi>
                                    </span>
                                  )}
                                </span>
                              )}
                            </p>
                            <p className="mt-0.5 truncate text-xs text-muted-foreground">
                              {hit.explanation}
                            </p>
                          </div>
                        </IntentLink>
                      </li>
                    ))}
                  </ul>
                )}

                {messages.length > 0 && (
                  <div className="space-y-3 px-4 pt-1 pb-4">
                    {messages.map((msg) =>
                      msg.role === "user" ? (
                        <UserBubble key={msg.id} msg={msg} />
                      ) : (
                        <AssistantBubble
                          key={msg.id}
                          msg={msg}
                          onNavigate={setOpen}
                          onActionSettled={settleAction}
                        />
                      )
                    )}
                    {/* Only until the first step lands, which is now near-immediate — after
                        that ChatActivity names the stage actually running, rather than
                        claiming a search that may already be finished. */}
                    {awaitingFirstToken && (
                      <div className="flex items-center gap-2 text-sm text-muted-foreground">
                        <OrbitMark reduceMotion={reduceMotion} />
                        Looking through your network…
                      </div>
                    )}
                    <div ref={threadEndRef} />
                  </div>
                )}

                {messages.length === 0 && chatPending && (
                  <div className="flex items-center gap-2 px-4 pt-1 pb-4 text-sm text-muted-foreground">
                    <OrbitMark reduceMotion={reduceMotion} />
                    Looking through your network…
                  </div>
                )}
              </div>
            </motion.div>
          )}
        </AnimatePresence>

        <AnimatePresence>
          {personContextActive && profileContact && (
            <motion.div
              key={`chip-${profileContact.id}`}
              initial={{ opacity: 0, y: 8, scale: 0.98 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: 6, scale: 0.98 }}
              transition={{ duration: DUR.base, ease: EASE_HOUSE }}
              className="flex items-center gap-2 self-center rounded-full border border-border/70 bg-card/95 py-1 pl-1 pr-1.5 shadow-md backdrop-blur-md"
            >
              <ContactAvatar
                contactId={profileContact.id}
                firstName={profileContact.firstName}
                fullName={profileContact.fullName}
                profileImageUrl={profileContact.profileImageUrl}
                size="sm"
                className="size-6"
              />
              <p className="truncate text-xs text-muted-foreground">
                Asking about{" "}
                <span className="font-medium text-foreground">
                  {profileContact.displayName}
                </span>
              </p>
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                className="shrink-0 rounded-full text-muted-foreground"
                aria-label="Dismiss person context"
                onClick={() => setChipDismissed(true)}
              >
                <X className="size-3.5" />
              </Button>
            </motion.div>
          )}
        </AnimatePresence>

        {fileChips.length > 0 && (
          <ul aria-label="Attached files" aria-live="polite" className="flex flex-wrap justify-center gap-1.5">
            {fileChips.map((chip) => (
              <li
                key={chip.id}
                title={chip.error}
                className={cn(
                  "flex max-w-full items-center gap-1.5 rounded-full border bg-card/95 py-0.5 pl-2.5 pr-0.5 text-xs shadow-sm backdrop-blur-md",
                  chip.status === "failed"
                    ? "border-destructive/40 text-destructive"
                    : "border-border/60 text-foreground/80"
                )}
              >
                {chip.status === "reading" ? (
                  <Loader2 className="size-3.5 shrink-0 animate-spin text-muted-foreground" aria-hidden />
                ) : (
                  <Paperclip className="size-3.5 shrink-0" aria-hidden />
                )}
                <span className="min-w-0 truncate">
                  {chip.name}
                  {chip.status === "reading" && <span className="text-muted-foreground"> · reading…</span>}
                  {chip.status === "failed" && <span> · {chip.error || "couldn’t be read"}</span>}
                </span>
                <Button
                  type="button"
                  size="icon-xs"
                  variant="ghost"
                  className="shrink-0 rounded-full text-muted-foreground"
                  aria-label={`Remove ${chip.name}`}
                  onClick={() => removeFile(chip.id)}
                >
                  <X className="size-3" />
                </Button>
              </li>
            ))}
          </ul>
        )}

        <motion.div
          ref={pillRef}
          // Files dropped on the pill attach to the question.
          onDragOver={(e) => {
            if (e.dataTransfer.types.includes("Files")) e.preventDefault();
          }}
          onDrop={(e) => {
            if (!e.dataTransfer.files.length) return;
            e.preventDefault();
            addFiles([...e.dataTransfer.files]);
          }}
          className={cn(
            "flex h-12 items-center gap-2 rounded-full border border-border/70 bg-card/95 pl-4 pr-1.5 shadow-lg backdrop-blur-md",
            // The same focus ring as every other field (ui/input); the old primary/15 wash was
            // under the 3:1 a focus indicator needs.
            "focus-within:border-ring focus-within:ring-3 focus-within:ring-ring/50",
            personContextActive && "border-primary/25",
            open && "shadow-xl"
          )}
        >
          <Search className="size-4 shrink-0 text-muted-foreground" />
          <input
            id={inputId}
            ref={inputRef}
            type="text"
            aria-label="Ask your network"
            value={query}
            placeholder={placeholder}
            maxLength={CHAT_QUESTION_MAX_CHARS}
            autoComplete="off"
            className={cn(
              // 16px on phones: iOS Safari zooms the page into any focused input with
              // smaller text, which panned the whole dashboard sideways and cut its
              // edges off the moment the bar opened. Same rule as ui/input.tsx.
              "h-full min-w-0 flex-1 bg-transparent text-base outline-none md:text-sm",
              "placeholder:text-muted-foreground disabled:opacity-60"
            )}
            onFocus={() => setOpen(true)}
            onChange={(e) => {
              const next = e.target.value;
              setQuery(next);
              // Mid-answer the box is a follow-up, not a search of the network.
              if (!chatPending) runLiveSearch(next);
              if (next.trim()) setOpen(true);
            }}
            onKeyDown={(e) => {
              if (e.key === "ArrowUp" && !e.shiftKey && !query.trim()) {
                if (fillMostRecentUserMessage()) {
                  e.preventDefault();
                }
                return;
              }
              if (e.key === "Enter") {
                e.preventDefault();
                if (chatPending) {
                  // Queued for when this answer lands; a second one replaces it.
                  if (!query.trim()) return;
                  setQueuedNext(query.trim());
                  setQuery("");
                  return;
                }
                sendQuestion(query);
              }
            }}
          />
          {!open && !query && (
            <kbd className="hidden h-5 shrink-0 items-center rounded-md border border-border/60 bg-background px-1.5 font-sans text-2xs text-muted-foreground sm:inline-flex">
              ⌘J
            </kbd>
          )}
          {(query || open) && !chatPending && query && (
            <Button
              type="button"
              size="icon-xs"
              variant="ghost"
              className="shrink-0 rounded-full text-muted-foreground"
              aria-label="Clear"
              onClick={() => {
                setQuery("");
                setHits([]);
                if (messages.length === 0) setOpen(false);
              }}
            >
              <X className="size-3.5" />
            </Button>
          )}
          {open && (
            <>
              <input
                ref={fileInputRef}
                type="file"
                multiple
                accept={CHAT_ATTACH_ACCEPT}
                className="sr-only"
                tabIndex={-1}
                aria-hidden="true"
                onChange={(e) => {
                  addFiles([...(e.target.files ?? [])]);
                  e.target.value = "";
                }}
              />
              <Button
                type="button"
                size="icon-xs"
                variant="ghost"
                className="shrink-0 rounded-full text-muted-foreground"
                aria-label="Attach files"
                disabled={fileCount >= CHAT_ATTACHMENTS_MAX}
                onClick={() => fileInputRef.current?.click()}
              >
                <Paperclip className="size-3.5" />
              </Button>
            </>
          )}
          {chatPending ? (
            <Button
              type="button"
              size="icon-sm"
              className="size-9 shrink-0 rounded-full bg-primary text-primary-foreground hover:bg-primary/90"
              onClick={stopAnswer}
              aria-label="Stop answer"
            >
              <Square className="size-3 fill-current" />
            </Button>
          ) : (
            <Button
              type="button"
              size="icon-sm"
              disabled={filesReading || (!query.trim() && !lastUserQuery)}
              className="size-9 shrink-0 rounded-full bg-primary text-primary-foreground hover:bg-primary/90"
              onClick={() => {
                if (!query.trim()) {
                  fillMostRecentUserMessage();
                  return;
                }
                sendQuestion(query);
              }}
              aria-label={query.trim() ? "Ask" : "Recall last message"}
            >
              <ArrowUp className="size-3.5" />
            </Button>
          )}
        </motion.div>
        {queuedNext && (
          <p
            // Its own card: this sits under the bar, over whatever page is behind it.
            className="mx-auto mt-1.5 flex w-fit max-w-full items-center gap-1 rounded-full border border-border/60 bg-card py-0.5 pl-3 pr-1 text-xs text-muted-foreground shadow-sm"
            aria-live="polite"
          >
            <span className="min-w-0 truncate">Next: {queuedNext}</span>
            <Button
              type="button"
              size="icon-xs"
              variant="ghost"
              className="shrink-0 rounded-full text-muted-foreground"
              aria-label="Remove queued message"
              onClick={() => setQueuedNext(null)}
            >
              <X className="size-3" />
            </Button>
          </p>
        )}
        {creditsLeft !== null && creditsLeft > 0 && creditsLeft <= FREE_LOW_CREDITS && (
          <p className="px-4 pb-2 text-xs text-muted-foreground">
            {creditsLeft} AI {creditsLeft === 1 ? "credit" : "credits"} left this month
          </p>
        )}
      </motion.div>
    </motion.div>
  );
}

/** A suggested question with the company it names drawn in that company's brand color. */
function BrandedQuestion({ question, company }: { question: string; company?: string }) {
  const at = company ? question.lastIndexOf(company) : -1;
  if (!company || at < 0) return <>{question}</>;
  return (
    <>
      {question.slice(0, at)}
      <span
        className={cn("font-medium", companyBrandText(company)?.className)}
        style={companyBrandText(company)?.style}
      >
        {company}
      </span>
      {question.slice(at + company.length)}
    </>
  );
}

const UserBubble = memo(function UserBubble({ msg }: { msg: UserMessage }) {
  return (
    <div className="flex justify-end">
      <div className="max-w-[85%] rounded-2xl rounded-br-md bg-primary/[0.08] px-3 py-1.5 text-sm text-ink dark:bg-primary/[0.14]">
        {msg.content}
      </div>
    </div>
  );
});

const AssistantBubble = memo(function AssistantBubble({
  msg,
  onNavigate,
  onActionSettled,
}: {
  msg: AssistantMessage;
  onNavigate: (open: boolean) => void;
  onActionSettled: (assistantId: string, actionId: string, next: StoredProposedAction) => void;
}) {
  const steps = msg.steps ?? [];
  const nameById = useMemo(() => {
    const map = new Map<string, string>();
    for (const c of msg.retrieved) map.set(c.id, c.fullName);
    for (const r of msg.recommendations) if (r.contact_id) map.set(r.contact_id, r.name);
    return map;
  }, [msg.retrieved, msg.recommendations]);
  // Same rule as the chat page: a person the answer placed inline is shown there, beside the
  // sentence that says why, and not again in the list below.
  const placed = useMemo(() => new Set(peopleIdsIn(msg.answer)), [msg.answer]);
  const listed = msg.recommendations.filter((r) => !r.contact_id || !placed.has(r.contact_id));
  const renderPeople = (ids: string[]) => (
    <div className="space-y-2">
      {ids.map((id) => {
        const rec = msg.recommendations.find((r) => r.contact_id === id);
        const person = msg.blocks?.people[id];
        // While streaming the recommendations have not arrived yet; the block data names them.
        const shown = rec ?? (person
          ? { contact_id: id, recruiter_id: null, name: person.name, reason: person.subtitle ?? "", suggested_action: "", draft_message: null }
          : null);
        return shown ? <MiniRecommendation key={id} rec={shown} /> : null;
      })}
    </div>
  );
  return (
    <div className="space-y-2">
      {steps.length > 0 && (
        <ChatActivity
          steps={steps}
          state={msg.streaming ? "live" : "final"}
          variant="compact"
        />
      )}
      {msg.answer && (
        <div className="text-sm leading-relaxed text-foreground/90">
          <ChatMarkdown
            blocks={msg.blocks}
            streaming={msg.streaming}
            evidence={msg.evidence}
            messageId={msg.messageId ?? undefined}
            renderPeople={renderPeople}
          >
            {msg.answer}
          </ChatMarkdown>
        </div>
      )}
      {msg.stopped && (
        <p className="text-xs text-muted-foreground">Stopped — this turn wasn’t saved.</p>
      )}
      {/* The same confirm cards as /chat; their buttons wait for the saved row's id. */}
      {(msg.proposedActions?.length ?? 0) > 0 && (
        <ProposedActionsList
          messageId={msg.messageId ?? msg.id}
          actions={msg.proposedActions!}
          nameById={nameById}
          pending={!msg.messageId}
          onSettled={(actionId, next) => onActionSettled(msg.id, actionId, next)}
        />
      )}
      {listed.map((r) => (
        <MiniRecommendation
          key={r.recruiter_id || r.contact_id || r.name}
          rec={r}
        />
      ))}
      {msg.retrieved.length > 0 &&
        msg.recommendations.length === 0 && (
          <div className="flex flex-wrap gap-1.5">
            {msg.retrieved.slice(0, 6).map((c) => (
              <IntentLink
                key={c.id}
                href={`/contacts/${c.id}`}
                className="rounded-full bg-muted/60 px-2.5 py-1 text-xs text-foreground/80 transition-colors hover:bg-primary/[0.08] hover:text-ink"
                onClick={() => onNavigate(false)}
              >
                {c.fullName}
              </IntentLink>
            ))}
          </div>
        )}
    </div>
  );
});

const MiniRecommendation = memo(function MiniRecommendation({
  rec,
}: {
  rec: ChatRecommendation;
}) {
  const [pending, start] = useTransition();
  const href = rec.recruiter_id
    ? `/recruiters/${rec.recruiter_id}`
    : rec.contact_id
      ? `/contacts/${rec.contact_id}`
      : "#";
  const canRemind = Boolean(rec.contact_id);

  return (
    <div className="rounded-2xl border border-border/60 bg-background/60 p-3">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0 flex-1">
          <Link
            href={href}
            className="text-sm font-medium text-ink hover:underline"
          >
            {rec.name}
          </Link>
          {rec.recruiter_id && (
            <span className="text-xs text-muted-foreground"> · Recruiter</span>
          )}
          <p className="mt-0.5 text-xs text-muted-foreground">{rec.reason}</p>
          {rec.suggested_action && (
            <p className="mt-1 text-xs">
              <span className="text-muted-foreground">Next: </span>
              {rec.suggested_action}
            </p>
          )}
        </div>
        {canRemind && (
          <Button
            size="xs"
            variant="outline"
            className="rounded-full"
            disabled={pending}
            onClick={() =>
              start(async () => {
                await createReminder({
                  contactId: rec.contact_id!,
                  title: `Reach out to ${rec.name}`,
                  description: rec.suggested_action,
                  dueDate: new Date(
                    Date.now() + 3 * 24 * 60 * 60 * 1000
                  ).toISOString(),
                });
                toast.success(TOAST_COPY.reminderSet);
              })
            }
          >
            Remind me
          </Button>
        )}
      </div>
      {rec.draft_message && (
        <div className="mt-2 rounded-xl bg-muted/50 p-2 text-xs text-muted-foreground whitespace-pre-wrap">
          {rec.draft_message}
        </div>
      )}
    </div>
  );
});
