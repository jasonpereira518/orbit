"use client";

import { useEffect, useId, useOptimistic, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Send } from "lucide-react";
import { sendMailSampleAction, setMailModeAction } from "@/actions/admin";
import { ConfirmActionDialog } from "@/components/admin/confirm-action-dialog";
import { Button } from "@/components/ui/button";
import { isOffline, onReconnect, retryConnectionNow } from "@/lib/connectivity-store";
import { friendlyError } from "@/lib/errors";
import { MAILS, type MailId, type MailMode } from "@/lib/orbit-mail/catalogue";
import { toast } from "@/lib/toast";
import { cn } from "@/lib/utils";

/** The Pages tab's segmented control, for a choice of a few words. */
function Choices({ label, className, children }: { label: string; className?: string; children: React.ReactNode }) {
  return (
    <div
      role="radiogroup"
      aria-label={label}
      className={cn("inline-flex rounded-lg border border-border/70 bg-muted/40 p-0.5", className)}
    >
      {children}
    </div>
  );
}

function Choice({ on, className, ...props }: { on: boolean } & React.ComponentProps<"button">) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={on}
      className={cn(
        "whitespace-nowrap rounded-md px-2.5 py-1 text-xs transition-colors duration-fast disabled:opacity-60",
        on ? "bg-primary/12 font-medium text-primary shadow-sm" : "text-muted-foreground hover:text-foreground",
        className
      )}
      {...props}
    />
  );
}

/**
 * Reads the page again as soon as Orbit can be reached. Not simply a refresh: one that can't get
 * through leaves the page for the browser's own error screen.
 */
async function refreshOnceReachable(refresh: () => void) {
  await retryConnectionNow();
  if (!isOffline()) return refresh();
  const stop = onReconnect(() => {
    stop();
    refresh();
  });
}

/**
 * Who one email is on for. Everyone asks first, because from the next send it reaches people;
 * the other two only narrow who gets it, so they save at once.
 */
export function MailModeSwitch({ id, mode }: { id: MailId; mode: MailMode }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [shown, show] = useOptimistic(mode);
  const name = `“${MAILS[id].name}”`;

  // A save can fail here after it went through, when only its answer is lost. So a failure asks
  // what is saved, before it is passed on.
  const save = async (next: MailMode) => {
    try {
      await setMailModeAction({ id, mode: next });
    } catch (err) {
      await refreshOnceReachable(() => router.refresh());
      throw err;
    }
  };

  const narrow = (next: "off" | "operators") =>
    start(async () => {
      show(next);
      try {
        await save(next);
        toast.success(next === "off" ? `${name} is off` : `${name} goes to operators only`);
      } catch (err) {
        toast.error(friendlyError(err, "That didn’t save — try again?"));
      }
    });

  const everyone = shown === "everyone";
  return (
    <Choices label={`Who gets ${name}`}>
      <Choice on={shown === "off"} disabled={pending} onClick={() => shown !== "off" && narrow("off")}>
        Off
      </Choice>
      <Choice on={shown === "operators"} disabled={pending} onClick={() => shown !== "operators" && narrow("operators")}>
        Operators only
      </Choice>
      {everyone ? (
        <Choice on disabled={pending}>
          Everyone
        </Choice>
      ) : (
        <ConfirmActionDialog
          trigger={
            <Choice on={false} disabled={pending}>
              Everyone
            </Choice>
          }
          title={`Switch ${name} to everyone?`}
          description="From the next send, it goes to every account it is meant for, except people who turned it off."
          confirmLabel="Switch to everyone"
          askReason={false}
          onConfirm={() => save("everyone")}
        />
      )}
    </Choices>
  );
}

export type MailPreviewCase = {
  id: string;
  label: string;
  subject: string;
  text: string;
  light: string;
  dark: string;
};

const PHONE = 390;
const COMPUTER = 680;
/** Both sizes scroll inside, as an email does in its app. */
const FRAME_HEIGHT = 720;

/**
 * One email at the width of a device, made smaller as a whole where that doesn't fit, so that a
 * computer's layout stays a computer's on a phone.
 *
 * The email is handed over as text because Orbit's pages refuse to be framed. The empty
 * `sandbox` lets it run nothing, move this page or open a window.
 */
function MailFrame({ html, width, label, title }: { html: string; width: number; label: string; title: string }) {
  const box = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState(1);
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const observer = new ResizeObserver(() => setScale(Math.min(1, el.clientWidth / width)));
    observer.observe(el);
    return () => observer.disconnect();
  }, [width]);

  return (
    <figure className="max-w-full" style={{ width }}>
      <figcaption className="mb-1.5 text-xs text-muted-foreground">
        {label} <span className="tabular-nums">· {width}px</span>
      </figcaption>
      <div ref={box} className="overflow-hidden rounded-lg ring-1 ring-border" style={{ height: FRAME_HEIGHT * scale }}>
        <iframe
          sandbox=""
          // Without a new window to open, a link does nothing. As sent, it would load in the frame, which refuses it.
          srcDoc={html.replace("<head>", '<head><base target="_blank">')}
          title={title}
          className="block origin-top-left"
          style={{ width, height: FRAME_HEIGHT, transform: `scale(${scale})` }}
        />
      </div>
    </figure>
  );
}

/** The chosen email in each of its cases, and a way to get one in a real inbox. */
export function MailPreview({ id, cases, canSend }: { id: MailId; cases: MailPreviewCase[]; canSend: boolean }) {
  const [caseId, setCaseId] = useState(cases[0].id);
  const [theme, setTheme] = useState<"light" | "dark">("light");
  const [sending, start] = useTransition();
  const whyNot = useId();
  const shown = cases.find((c) => c.id === caseId) ?? cases[0];
  const { name } = MAILS[id];

  const send = () =>
    start(async () => {
      try {
        const result = await sendMailSampleAction({ id, caseId: shown.id });
        if (result.ok) toast.success("Sent to your own address");
        else toast.failure(result);
      } catch (err) {
        toast.error(friendlyError(err, "That didn’t send — try again?"));
      }
    });

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <Choices label="Case" className="flex-wrap">
          {cases.map((c) => (
            <Choice key={c.id} on={c.id === shown.id} onClick={() => setCaseId(c.id)}>
              {c.label}
            </Choice>
          ))}
        </Choices>
        <Choices label="Theme">
          <Choice on={theme === "light"} onClick={() => setTheme("light")}>
            Light
          </Choice>
          <Choice on={theme === "dark"} onClick={() => setTheme("dark")}>
            Dark
          </Choice>
        </Choices>
        <Button size="sm" variant="outline" disabled={!canSend || sending} aria-describedby={canSend ? undefined : whyNot} onClick={send}>
          <Send aria-hidden />
          {sending ? "Sending…" : "Send me this one"}
        </Button>
        {!canSend && (
          <p id={whyNot} className="text-xs text-muted-foreground">
            Sending isn’t set up here: RESEND_API_KEY or RESEND_FROM_EMAIL is missing.
          </p>
        )}
      </div>

      <p className="break-words text-sm">
        <span className="mr-2 text-xs text-muted-foreground">Subject</span>
        {shown.subject}
      </p>

      <div className="flex flex-wrap gap-6">
        <MailFrame html={shown[theme]} width={PHONE} label="Phone" title={`${name} on a phone`} />
        <MailFrame html={shown[theme]} width={COMPUTER} label="Computer" title={`${name} on a computer`} />
      </div>

      <div>
        <h3 className="mb-1.5 text-xs text-muted-foreground">Plain text</h3>
        <pre className="whitespace-pre-wrap break-words rounded-lg bg-muted/60 p-3 font-mono text-xs">{shown.text}</pre>
      </div>
    </div>
  );
}
