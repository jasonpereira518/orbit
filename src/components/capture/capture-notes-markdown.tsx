import ReactMarkdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import { safeChatHref } from "@/lib/safe-links";

/**
 * Typed notes can carry markdown now (the notes box has shortcuts for it), so they render.
 * Not `ChatMarkdown`: that one rewrites model output ("a. - b" into a list) and expands chat
 * directives, which would tidy a person's own notes. Same type scale as the plain text it
 * replaces — headings are emphasis here, not a size jump inside a small card.
 */
const NOTES_MARKDOWN: Components = {
  // `pre-line` keeps a single Enter as a line break, as the plain text did; markdown alone
  // would run two jotted lines into one sentence.
  p: ({ children }) => <p className="mb-2 whitespace-pre-line last:mb-0">{children}</p>,
  strong: ({ children }) => <strong className="font-semibold">{children}</strong>,
  ul: ({ children }) => <ul className="mb-2 list-disc space-y-0.5 pl-5 last:mb-0">{children}</ul>,
  ol: ({ children }) => <ol className="mb-2 list-decimal space-y-0.5 pl-5 last:mb-0">{children}</ol>,
  h1: ({ children }) => <p className="mb-1 font-semibold">{children}</p>,
  h2: ({ children }) => <p className="mb-1 font-semibold">{children}</p>,
  h3: ({ children }) => <p className="mb-1 font-semibold">{children}</p>,
  // The card clips overflow, so a long fenced line scrolls instead of being cut off.
  pre: ({ children }) => <pre className="mb-2 overflow-x-auto last:mb-0">{children}</pre>,
  code: ({ children }) => <code className="rounded bg-muted px-1 text-[0.9em]">{children}</code>,
  // Notes are often pasted from mail or the web; a link goes through the same allowlist as
  // chat's and opens out of the app, or stays text.
  a: ({ href, children }) => {
    const safe = safeChatHref(href);
    if (!safe) return <span>{children}</span>;
    return (
      <a href={safe} target="_blank" rel="noopener noreferrer nofollow" referrerPolicy="no-referrer" className="text-primary underline underline-offset-2">
        {children}
      </a>
    );
  },
};
/** Pasted markdown could point an image at any host, fetched the moment it renders. */
const NO_IMAGES = ["img"];
const REMARK_PLUGINS = [remarkGfm];

/**
 * Render this in a Server Component and pass the result down. The parser is about 40 KB gz, and
 * notes that are already saved never change on screen, so a browser has no use for it.
 */
export function CaptureNotesMarkdown({ text }: { text: string }) {
  return (
    <ReactMarkdown remarkPlugins={REMARK_PLUGINS} components={NOTES_MARKDOWN} disallowedElements={NO_IMAGES}>
      {text}
    </ReactMarkdown>
  );
}
