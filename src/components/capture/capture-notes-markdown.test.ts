/**
 * A person's own typed notes, rendered on the server for the capture results page. Checks what
 * must not change if the parser or its options do: line breaks, no images, no unsafe links.
 */
import assert from "node:assert/strict";
import { it } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { CaptureNotesMarkdown } from "@/components/capture/capture-notes-markdown";

const html = (text: string) => renderToStaticMarkup(createElement(CaptureNotesMarkdown, { text }));

it("renders the notes box's shortcuts and keeps a single Enter as a line break", () => {
  assert.equal(
    html("Met **Dana**\nat the fair\n\n- send deck"),
    '<p class="mb-2 whitespace-pre-line last:mb-0">Met <strong class="font-semibold">Dana</strong>\nat the fair</p>\n' +
      '<ul class="mb-2 list-disc space-y-0.5 pl-5 last:mb-0">\n<li>send deck</li>\n</ul>',
  );
});

it("never loads a pasted image, and leaves an unsafe link as text", () => {
  const out = html("![x](https://example.com/pixel.png) [bank](https://example.com/?d=" + "a".repeat(80) + ") <img src=x>");
  assert.ok(!out.includes("<img"), out);
  assert.ok(!out.includes("href"), out);
  assert.match(out, /<span>bank<\/span>/);
});
