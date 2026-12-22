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
import { LIST_INTENT_DELAY_MS } from "@/lib/intent-prefetch";

type LinkProps = ComponentProps<typeof IntentLink>;
const EVENTS = ["onPointerEnter", "onFocus", "onTouchStart"] as const;
const HANDLERS = [...EVENTS, "onPointerLeave"] as const;

// Just enough of a DOM for react-dom to commit a tree of `null`. The timers are looked up on
// each call, so a test's mocked clock reaches the link.
const g = globalThis as Record<string, unknown>;
g.window ??= {
  event: undefined,
  HTMLIFrameElement: class {},
  document: { activeElement: null },
  setTimeout: (run: () => void, ms: number) => setTimeout(run, ms),
  clearTimeout: (id: NodeJS.Timeout) => clearTimeout(id),
};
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
  const fire = (name: (typeof HANDLERS)[number], event: unknown = {}) =>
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
      onPointerLeave: (e) => seen.push(["onPointerLeave", e]),
    });
    for (const name of HANDLERS) fire(name, `${name} event`);
    assert.deepEqual(seen, HANDLERS.map((name) => [name, `${name} event`]));
  });

  it("passes an object href through without prefetching it", () => {
    const href = { pathname: "/chat", query: { contact: "c1" } };
    const { prefetched, link, fire } = mount({ href });
    for (const name of EVENTS) fire(name);
    assert.deepEqual(prefetched, []);
    assert.equal(link().href, href);
  });
});

describe("IntentLink prefetchOnRest", () => {
  const page = ["/events/1", { kind: "full" }];

  it("waits until the pointer has rested on the link", (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const { prefetched, fire } = mount({ href: "/events/1", prefetchOnRest: true });
    fire("onPointerEnter");
    t.mock.timers.tick(LIST_INTENT_DELAY_MS - 1);
    assert.deepEqual(prefetched, []);
    t.mock.timers.tick(1);
    assert.deepEqual(prefetched, [page]);
  });

  it("asks for nothing when the pointer only crosses it", (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const { prefetched, fire } = mount({ href: "/events/1", prefetchOnRest: true });
    fire("onPointerEnter");
    t.mock.timers.tick(LIST_INTENT_DELAY_MS - 1);
    fire("onPointerLeave");
    t.mock.timers.tick(LIST_INTENT_DELAY_MS);
    assert.deepEqual(prefetched, []);
  });

  // A tap and a click both enter the link first, so the wait is already running.
  for (const name of ["onFocus", "onTouchStart"] as const) {
    it(`${name} asks at once, and only once`, (t) => {
      t.mock.timers.enable({ apis: ["setTimeout"] });
      const { prefetched, fire } = mount({ href: "/events/1", prefetchOnRest: true });
      fire("onPointerEnter");
      fire(name);
      assert.deepEqual(prefetched, [page]);
      t.mock.timers.tick(LIST_INTENT_DELAY_MS);
      assert.deepEqual(prefetched, [page]);
    });
  }

  it("does not reach the <Link>, which would put it on the <a>", () => {
    const { link } = mount({ href: "/events/1", prefetchOnRest: true });
    assert.equal("prefetchOnRest" in link(), false);
  });
});
