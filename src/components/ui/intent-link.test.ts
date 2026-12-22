/**
 * What a hover does to the router, and what it must not do to the link. Rendered by real React
 * on a fake root, as in `scripts/smoke-capture-fanout-hook.ts`: a static render ignores state
 * set after it, and state left behind on the link is the bug this guards against.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createElement, type ComponentProps, type ReactElement } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import {
  AppRouterContext,
  type AppRouterInstance,
} from "next/dist/shared/lib/app-router-context.shared-runtime";
import { IntentLink } from "@/components/ui/intent-link";

type LinkProps = ComponentProps<typeof IntentLink>;
const EVENTS = ["onPointerEnter", "onFocus", "onTouchStart"] as const;

// Just enough of a DOM for react-dom to commit a tree of `null`.
const g = globalThis as Record<string, unknown>;
g.window ??= { event: undefined, HTMLIFrameElement: class {}, document: { activeElement: null } };
const noop = () => {};
function fakeContainer(): Element {
  const doc = { nodeType: 9, addEventListener: noop, removeEventListener: noop };
  const el = { nodeType: 1, nodeName: "DIV", tagName: "DIV", namespaceURI: "http://www.w3.org/1999/xhtml" };
  return { ...el, ownerDocument: doc, addEventListener: noop, removeEventListener: noop } as unknown as Element;
}

/** Mounts an IntentLink and hands back the `<Link>` it last rendered and what the router was asked for. */
function mount(props: LinkProps) {
  const prefetched: unknown[][] = [];
  const router = { prefetch: (...args: unknown[]) => prefetched.push(args) } as unknown as AppRouterInstance;
  const rendered: ReactElement<LinkProps>[] = [];
  function Harness() {
    rendered.push(IntentLink(props));
    return null;
  }
  const root = createRoot(fakeContainer());
  flushSync(() => root.render(createElement(AppRouterContext.Provider, { value: router }, createElement(Harness))));
  const link = () => rendered[rendered.length - 1].props;
  const fire = (name: (typeof EVENTS)[number], event: unknown = {}) =>
    flushSync(() => (link()[name] as (e: unknown) => void)(event));
  return { prefetched, link, fire };
}

describe("IntentLink", () => {
  for (const name of EVENTS) {
    it(`${name} asks the router for the whole page`, () => {
      const { prefetched, fire } = mount({ href: "/events/1" });
      assert.deepEqual(prefetched, [], "nothing before a sign of intent");
      fire(name);
      assert.deepEqual(prefetched, [["/events/1", { kind: "full" }]]);
    });
  }

  // A link left at `true` is rendered in full again by Next after every save and refresh.
  for (const prefetch of [undefined, null, "auto"] as const) {
    it(`leaves the link's own prefetch at ${prefetch} after the hover`, () => {
      const { link, fire } = mount({ href: "/events/1", prefetch });
      for (const name of EVENTS) fire(name);
      assert.equal(link().prefetch, prefetch);
    });
  }

  // `false` means never; at `true` Next's own hover and touch handlers already fetch it in full.
  for (const prefetch of [true, false]) {
    it(`a caller's prefetch={${prefetch}} is passed on and adds no request`, () => {
      const { prefetched, link, fire } = mount({ href: "/events/1", prefetch });
      for (const name of EVENTS) fire(name);
      assert.deepEqual(prefetched, []);
      assert.equal(link().prefetch, prefetch);
    });
  }

  it("runs the caller's own handlers with the event", () => {
    const seen: unknown[][] = [];
    const { fire } = mount({
      href: "/events/1",
      onPointerEnter: (e) => seen.push(["onPointerEnter", e]),
      onFocus: (e) => seen.push(["onFocus", e]),
      onTouchStart: (e) => seen.push(["onTouchStart", e]),
    });
    for (const name of EVENTS) fire(name, `${name} event`);
    assert.deepEqual(seen, EVENTS.map((name) => [name, `${name} event`]));
  });

  it("passes an object href through without prefetching it", () => {
    const href = { pathname: "/chat", query: { contact: "c1" } };
    const { prefetched, link, fire } = mount({ href });
    for (const name of EVENTS) fire(name);
    assert.deepEqual(prefetched, []);
    assert.equal(link().href, href);
  });
});
