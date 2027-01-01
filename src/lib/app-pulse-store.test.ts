import "../../scripts/smoke/_env";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { after, describe, it } from "node:test";
import { setAdminViewer, useAdminViewer } from "@/lib/admin-viewer";
import * as mod from "@/lib/app-pulse-store";
import { captureStore, installBrowser } from "@/lib/test-support/external-store-harness";

const env = installBrowser();
after(() => env.restore());
// `getAppPulse` is a Server Action; with no session it rejects, which `refreshPulse` swallows
// (reporting to the connectivity store). That is enough to observe the store's emissions.
const store = captureStore<mod.PulseSnapshot>(mod.useAppPulse);

describe("app-pulse-store", () => {
  it("initial and SSR snapshots are the same stable EMPTY object", () => {
    const s = store.getSnapshot();
    assert.deepEqual(s, { pulse: null, loading: false });
    assert.equal(store.getSnapshot(), s);
    assert.equal(store.getServerSnapshot(), s);
    assert.equal(store.getServerSnapshot(), store.getServerSnapshot());
  });

  it("first subscriber starts one interval and one visibility listener; the last stops them", () => {
    const off1 = store.subscribe(() => {});
    assert.equal(env.intervals.size, 1);
    assert.equal([...env.intervals.values()][0].ms, mod.PULSE_MS);
    assert.equal(env.document.count("visibilitychange"), 1);
    const off2 = store.subscribe(() => {});
    assert.equal(env.intervals.size, 1);
    off1();
    assert.equal(env.intervals.size, 1);
    off2();
    assert.equal(env.intervals.size, 0);
    assert.equal(env.document.count("visibilitychange"), 0);
  });

  it("refresh emits loading:true then loading:false (new object each, stable between); shared while in flight", async () => {
    const seen: mod.PulseSnapshot[] = [];
    const off = store.subscribe(() => seen.push(store.getSnapshot()));
    const initial = store.getSnapshot();
    const a = mod.refreshPulse();
    const b = mod.refreshPulse();
    assert.equal(a, b, "ambient callers share the in-flight request");
    assert.equal(seen.length, 1);
    assert.equal(seen[0].loading, true);
    assert.notEqual(seen[0], initial);
    assert.equal(store.getSnapshot(), seen[0]);
    await a;
    assert.equal(seen.length, 2);
    assert.equal(seen[1].loading, false);
    assert.equal(seen[1].pulse, null);
    assert.equal(store.getSnapshot(), seen[1]);
    off();
  });

  it("the last unsubscribe resets the snapshot to the EMPTY constant without emitting", () => {
    let fired = 0;
    const off = store.subscribe(() => fired++);
    void mod.refreshPulse();
    assert.equal(fired, 1);
    assert.equal(store.getSnapshot().loading, true);
    off();
    assert.equal(fired, 1, "reset does not notify");
    assert.deepEqual(store.getSnapshot(), { pulse: null, loading: false });
    assert.equal(store.getSnapshot(), store.getServerSnapshot());
  });

  it("refreshes after a run of saves share one read, sent when the saves pause", (t) => {
    t.mock.timers.enable({ apis: ["Date"], now: 1_000_000 });
    let fired = 0;
    const off = store.subscribe(() => fired++);
    const pending = () => [...env.timeouts.values()].map((x) => x.ms);
    const before = env.timeouts.size;
    mod.refreshPulseSoon();
    t.mock.timers.setTime(1_000_400);
    mod.refreshPulseSoon();
    assert.equal(env.timeouts.size, before + 1, "the second save replaces the first one's read");
    assert.equal(pending().at(-1), mod.PULSE_SETTLE_MS);
    assert.equal(fired, 0, "nothing is read between two saves");
    // Someone who never pauses still gets the counts.
    t.mock.timers.setTime(1_000_000 + mod.PULSE_SETTLE_MAX_MS - 100);
    mod.refreshPulseSoon();
    assert.equal(pending().at(-1), 100);
    [...env.timeouts.values()].at(-1)!.fn();
    assert.equal(fired, 1);
    assert.equal(store.getSnapshot().loading, true);
    off();
  });
});

describe("who is looking", () => {
  /** The store again, with a server that answers. */
  const nodeRequire = createRequire(__filename);
  const load = (getAppPulse: () => Promise<unknown>): typeof mod => {
    const action = nodeRequire.resolve("../actions/app-pulse.ts");
    nodeRequire.cache[action] = { id: action, loaded: true, exports: { getAppPulse } } as unknown as NodeJS.Module;
    delete nodeRequire.cache[nodeRequire.resolve("./app-pulse-store.ts")];
    return nodeRequire("./app-pulse-store.ts");
  };
  const admin = captureStore<boolean>(useAdminViewer);

  it("is an admin once the pulse says so, and nobody after the shell has gone", async () => {
    let canOpenAdmin = true;
    const pulse = load(async () => ({ panel: { canOpenAdmin }, radarNew: 0 }));
    const { subscribe } = captureStore<mod.PulseSnapshot>(pulse.useAppPulse);
    assert.equal(admin.getSnapshot(), false);
    const off = subscribe(() => {});
    await pulse.refreshPulse();
    assert.equal(admin.getSnapshot(), true);
    assert.equal(admin.getServerSnapshot(), false);
    canOpenAdmin = false; // viewing the app as a user
    await pulse.refreshPulse(true);
    assert.equal(admin.getSnapshot(), false);
    canOpenAdmin = true;
    await pulse.refreshPulse(true);
    off();
    assert.equal(admin.getSnapshot(), false);
  });

  it("is nobody when the answer comes after the shell has gone", async () => {
    const pulse = load(async () => ({ panel: { canOpenAdmin: true }, radarNew: 0 }));
    captureStore<mod.PulseSnapshot>(pulse.useAppPulse).subscribe(() => {})();
    await pulse.refreshPulse();
    assert.equal(admin.getSnapshot(), false);
  });

  it("is still the admin on /admin when an answer for the app comes late", async () => {
    let answer!: (pulse: unknown) => void;
    const pulse = load(() => new Promise((resolve) => (answer = resolve)));
    const leaveApp = captureStore<mod.PulseSnapshot>(pulse.useAppPulse).subscribe(() => {});
    const asked = pulse.refreshPulse();
    leaveApp();
    setAdminViewer(true); // as the console’s own frame does
    answer({ panel: { canOpenAdmin: true }, radarNew: 0 });
    await asked;
    assert.equal(admin.getSnapshot(), true);
    setAdminViewer(false);
  });
});
