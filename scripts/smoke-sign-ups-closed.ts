/**
 * What a visitor meets on `/sign-up` while Clerk has sign-ups closed.
 *
 * WHY THIS EXISTS. Clerk's form answers a closed instance with "Access restricted" and no way
 * on, while every marketing button points at it. `/sign-up` offers the waitlist instead, and
 * the waitlist must then not say "Orbit is open, create a free account": it used to, because it
 * read only the stealth switch, and that sent people straight back to `/sign-up`. Both pages
 * now ask `areSignUpsClosed()`, so this renders both, in every mode.
 *
 * Clerk is stubbed by planting modules in `require.cache` before the pages load (the approach
 * in `smoke-extension-auth.ts`), and its environment endpoint by `mockFetch`.
 *
 * Run: npx tsx scripts/smoke-sign-ups-closed.ts
 */
import "./smoke/_env";
import { run } from "./smoke/_env";

import { createRequire } from "node:module";
import { checker } from "./smoke/check";
import { json, mockFetch, networkError, route, status } from "./smoke/http-mock";

const nodeRequire = createRequire(__filename);
const HOST = "clerk.example.test";
const env = process.env as Record<string, string | undefined>;
env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY = `pk_test_${Buffer.from(`${HOST}$`).toString("base64")}`;
delete env.SITE_STEALTH;

function plant(id: string, over: Record<string, unknown>) {
  const path = nodeRequire.resolve(id);
  const real = nodeRequire(id) as Record<string, unknown>;
  const Module = nodeRequire("node:module") as new (id: string) => { filename: string; loaded: boolean; exports: unknown };
  const stub = new Module(path);
  Object.assign(stub, { filename: path, loaded: true, exports: { ...real, ...over } });
  (nodeRequire.cache as Record<string, unknown>)[path] = stub;
}
/** Stands in for Clerk's form, so a page that renders it can be told from one that does not. */
const SignUp = () => null;
plant("@clerk/nextjs", { SignUp });
let signedInAs: string | null = null;
plant("@clerk/nextjs/server", { auth: async () => ({ userId: signedInAs }) });

const SignUpPage = nodeRequire("../src/app/(clerk)/(auth)/sign-up/[[...sign-up]]/page").default as (props: {
  params: Promise<{ "sign-up"?: string[] }>;
  searchParams: Promise<Record<string, string>>;
}) => Promise<unknown>;
const InterestPage = nodeRequire("../src/app/(site)/interest/page").default as (props: {
  searchParams: Promise<Record<string, string>>;
}) => Promise<unknown>;

type El = { type: unknown; props: Record<string, unknown> };
/** Every element in a rendered tree, props included. Hook-free components are called. */
function elements(node: unknown, out: El[] = []): El[] {
  if (Array.isArray(node)) node.forEach((child) => elements(child, out));
  else if (node && typeof node === "object" && "props" in node) {
    const el = node as El;
    out.push(el);
    if (typeof el.type === "function" && el.type.name === "SignUpsClosedNotice") {
      elements((el.type as (p: unknown) => unknown)(el.props), out);
    }
    Object.values(el.props ?? {}).forEach((value) => elements(value, out));
  }
  return out;
}
const hrefs = (els: El[]) => els.map((e) => e.props.href).filter((h): h is string => typeof h === "string");
const words = (els: El[]) =>
  els.flatMap((e) => [e.props.children].flat()).filter((c): c is string => typeof c === "string").join(" ");

run(async () => {
  const t = checker();
  let answer: () => Response = () => status(500);
  const http = mockFetch([route("GET", `https://${HOST}/v1/environment`, () => answer())]);
  const modeIs = (mode: string) => () => json({ user_settings: { sign_up: { mode } } });

  // The answer is remembered for a minute per instance; each case steps past that.
  const realNow = Date.now;
  let skipped = 0;
  Date.now = () => realNow() + skipped;
  const clerkSays = (next: () => Response) => {
    answer = next;
    skipped += 10 * 60_000;
  };

  const signUp = async (query: Record<string, string> = {}, steps?: string[]) =>
    elements(await SignUpPage({ params: Promise.resolve({ "sign-up": steps }), searchParams: Promise.resolve(query) }));
  const interest = async () => elements(await InterestPage({ searchParams: Promise.resolve({}) }));
  const hasForm = (els: El[]) => els.some((e) => e.type === SignUp);

  try {
    for (const mode of ["restricted", "waitlist"]) {
      console.log(`\nClerk says "${mode}"…`);
      clerkSays(modeIs(mode));
      const page = await signUp();
      t.check("a new visitor is offered the waitlist", hrefs(page).includes("/interest") && !hasForm(page), hrefs(page).join(", "));
      t.check("…with a way in for people who have an account", hrefs(page).includes("/sign-in"));
      t.check("…in copy without an em dash", words(page).length > 0 && !words(page).includes("—"), words(page));
      const fromPricing = await signUp({ redirect_url: "/pricing" });
      t.check("so is one arriving from pricing", hrefs(fromPricing).includes("/interest") && !hasForm(fromPricing));
      t.check("an invitation link reaches the form", hasForm(await signUp({ __clerk_ticket: "abc", __clerk_status: "sign_up" })));
      t.check("so do its later steps, which carry no ticket", hasForm(await signUp({}, ["verify-email-address"])));

      const waitlist = await interest();
      t.check("the waitlist does not send them back to /sign-up", waitlist.every((e) => e.props.signupOpen === undefined));
      t.check("…nor claim sign-up is open further down", waitlist.every((e) => e.props.openStops === undefined));
    }

    console.log("\nSomeone already signed in, sign-ups closed…");
    signedInAs = "smoke-sign-ups-closed-user";
    const outcome = await signUp().then(() => "rendered a page", (err: { digest?: string }) => String(err.digest));
    signedInAs = null;
    t.check("is carried into the app, never to the waitlist", /^NEXT_REDIRECT;.*;\/(dashboard|onboarding);/.test(outcome), outcome);

    console.log("\nSign-ups open in Clerk, with nothing else changed…");
    clerkSays(modeIs("public"));
    t.check("a new visitor gets the form again", hasForm(await signUp()));
    t.check("the waitlist says Orbit is open again", (await interest()).some((e) => e.props.signupOpen !== undefined));

    console.log("\nClerk cannot be asked…");
    clerkSays(() => status(503));
    t.check("the form shows, as it did before this check existed", hasForm(await signUp()));
    clerkSays(modeIs("restricted"));
    await signUp();
    clerkSays(() => networkError({ method: "GET", url: HOST, headers: {}, body: null }));
    t.check("a later failure keeps the last answer", !hasForm(await signUp()));
    const asked = http.calls.length;
    await signUp();
    await signUp();
    t.check("and Clerk is not asked again within the minute", http.calls.length === asked, `${http.calls.length - asked} extra`);
  } finally {
    Date.now = realNow;
    http.restore();
  }
  t.done("sign-ups closed smoke tests");
});
