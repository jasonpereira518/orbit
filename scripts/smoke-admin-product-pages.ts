/**
 * Renders the Growth tabs (Acquisition, Activation, Retention, Features) — once the Beta, Launch
 * and Retain pages — and Product's Emails tab against seeded data and walks the element tree.
 * They sit behind the admin gate in a browser, so this is the only way to run their loaders and
 * catch a column that does not exist before an operator opens the page.
 *
 * Run: npx tsx scripts/smoke-admin-product-pages.ts
 */
import "./smoke/_env";
import { run } from "./smoke/_env";
import { sql } from "drizzle-orm";
import { createElement, type ComponentProps } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { getDb } from "../src/db";
import AdminAcquisitionPage from "../src/app/(clerk)/(admin)/admin/growth/page";
import AdminActivationPage from "../src/app/(clerk)/(admin)/admin/growth/activation/page";
import AdminRetentionPage from "../src/app/(clerk)/(admin)/admin/growth/retention/page";
import AdminFeaturesPage from "../src/app/(clerk)/(admin)/admin/growth/features/page";
import AdminEmailsPage from "../src/app/(clerk)/(admin)/admin/product/emails/page";
import { GROWTH_TABS, PRODUCT_TABS } from "../src/components/admin/admin-tabs";
import { ADMIN_NAV } from "../src/components/admin/admin-nav";
import { MailPreview } from "../src/components/admin/orbit-mail-panel";
import { MAIL_CASES, MAIL_IDS, MAILS } from "../src/lib/orbit-mail/catalogue";

let failures = 0;
function check(label: string, ok: boolean, detail?: string) {
  if (ok) console.log(`  ok   ${label}`);
  else {
    failures++;
    console.error(`  FAIL ${label}${detail ? `\n       ${detail}` : ""}`);
  }
}

function textOf(node: unknown, out: string[] = [], depth = 0): string[] {
  if (node == null || typeof node === "boolean" || depth > 60) return out;
  if (typeof node === "string" || typeof node === "number") {
    out.push(String(node));
    return out;
  }
  if (Array.isArray(node)) {
    for (const c of node) textOf(c, out, depth + 1);
    return out;
  }
  if (typeof node === "object") {
    const el = node as { type?: unknown; props?: Record<string, unknown> };
    if (typeof el.type === "function") {
      try {
        const rendered = (el.type as (p: unknown) => unknown)(el.props ?? {});
        if (!(rendered instanceof Promise)) textOf(rendered, out, depth + 1);
      } catch {
        // client components and hooks cannot render here; their props' children are walked below
      }
    }
    if (el.props) for (const v of Object.values(el.props)) textOf(v, out, depth + 1);
  }
  return out;
}

/** The props of the first element of a kind in a page's tree, or null when it isn't there. */
function propsOf<P>(node: unknown, kind: (props: P) => unknown): P | null {
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = propsOf(child, kind);
      if (found) return found;
    }
    return null;
  }
  const el = node as { type?: unknown; props?: Record<string, unknown> } | null;
  if (typeof el !== "object" || !el?.props) return null;
  if (el.type === kind) return el.props as P;
  return propsOf(Object.values(el.props), kind);
}

/** The Emails tab, which has its own gate. `next dev` without Clerk is the one place a script passes it. */
async function emailsPage(mail?: string | string[]): Promise<{ text: string; preview: ComponentProps<typeof MailPreview> | null }> {
  const env = process.env as Record<string, string | undefined>;
  const saved = { NODE_ENV: env.NODE_ENV, ORBIT_DEMO_DATA: env.ORBIT_DEMO_DATA };
  Object.assign(env, { NODE_ENV: "development", ORBIT_DEMO_DATA: "off" });
  try {
    let tree: unknown;
    const text = await render(async () => (tree = await AdminEmailsPage({ searchParams: Promise.resolve({ mail }) })));
    return { text, preview: propsOf(tree, MailPreview) };
  } finally {
    for (const [name, value] of Object.entries(saved)) {
      if (value === undefined) delete env[name];
      else env[name] = value;
    }
  }
}

/** Client components that use hooks cannot render outside React; their warnings are noise here. */
async function render(page: () => Promise<unknown>): Promise<string> {
  const original = console.error;
  console.error = () => {};
  try {
    return textOf(await page()).join(" ");
  } finally {
    console.error = original;
  }
}

run(async () => {
  const db = await getDb();
  const U = "smoke-prodpages-user";
  await db.execute(sql`DELETE FROM user_settings WHERE user_id = ${U}`);
  await db.execute(sql`INSERT INTO user_settings (user_id, email, created_at, signup_utm_source, onboarding_path) VALUES (${U}, 'pp@example.test', now() - interval '10 days', 'reddit', 'capture')`);
  await db.execute(sql`DELETE FROM site_invites WHERE wave_id = 'w97'`);
  await db.execute(sql`INSERT INTO site_invites (email, wave_id, source, accepted_user_id) VALUES ('pp@example.test', 'w97', 'manual', ${U})`);

  const params = { searchParams: Promise.resolve({}) };
  console.log("navigation");
  check("the console links to Growth", ADMIN_NAV.some((n) => n.href === "/admin/growth"));
  for (const href of ["/admin/growth/activation", "/admin/growth/retention", "/admin/growth/features"]) {
    check(`Growth has a ${href} tab`, GROWTH_TABS.some((t) => t.href === href));
  }

  console.log("\nActivation");
  const activation = await render(() => AdminActivationPage(params));
  check("renders the wave table with the seeded wave", activation.includes("Invite waves") && activation.includes("w97"));
  check("shows the first cliff", activation.includes("The first cliff"));
  check("never names the account", !activation.includes("pp@example.test") && !activation.includes(U));

  console.log("\nAcquisition");
  process.env.ANALYTICS_SALT ??= "smoke-prodpages-salt";
  const acquisition = await render(() => AdminAcquisitionPage(params));
  check("renders sign-ups by first touch with the seeded source", acquisition.includes("Sign-ups by first touch") && acquisition.includes("reddit"));

  console.log("\nFeatures");
  const features = await render(() => AdminFeaturesPage(params));
  check("says what zeros mean for new surfaces", features.includes("not measured"));

  console.log("\nRetention");
  const retention = await render(() => AdminRetentionPage(params));
  check("renders retention and pools", retention.includes("Retention by signup month") && retention.includes("Going cold"));
  check("withholds a churn rate under 100 subscribers", retention.includes("withheld below"));

  console.log("\nEmails");
  check("Product has an Emails tab", PRODUCT_TABS.some((t) => t.href === "/admin/product/emails"));
  const { text, preview: none } = await emailsPage();
  check("Emails lists all 19 and Radar's two", MAIL_IDS.every((id) => text.includes(MAILS[id].name) && text.includes(MAILS[id].sent)));
  check(
    "one with no switch says why",
    ["Not built yet", "Sent the old way for now", "Sent by Clerk"].every((words) => text.includes(words))
  );
  check("the counts say what they cover", text.includes("last 30 days"));
  check(
    "Came back says it counts returns by the email's link, on a computer and on a phone",
    text.includes("by the email’s link, within a day") && text.includes("by its link within a day") && !text.includes("opened Orbit")
  );
  check("nothing is chosen until one is", none === null);
  for (const mail of ["nonsense", "constructor", "welcome", "", ["credits", "radar_monday"]]) {
    check(`?mail=${JSON.stringify(mail)} shows the list with nothing chosen`, (await emailsPage(mail)).preview === null);
  }
  for (const id of MAIL_IDS.filter((mail) => MAILS[mail].state === "live")) {
    const { preview } = await emailsPage(id);
    check(`choosing ${id} brings all its cases`, preview?.id === id && preview.cases.map((c) => c.id).join() === MAIL_CASES[id]!.map((c) => c.id).join());
    const markup = renderToStaticMarkup(createElement(MailPreview, preview!));
    const frames = markup.match(/<iframe [^>]*>/g) ?? [];
    check(
      "both sizes are locked down, named, and text instead of an address",
      frames.length === 2 && frames.every((f) => / sandbox=""/.test(f) && / srcDoc="/i.test(f) && / title="[^"]/.test(f) && !/ src="/.test(f)),
      frames.map((f) => f.slice(0, 80)).join("\n       ")
    );
    check("a link in a preview only asks for a new window, which the frame can't open", frames.every((f) => f.includes("&lt;base target=&quot;_blank&quot;")));
    check("the subject is shown", markup.includes(preview!.cases[0].subject));
    check("sending says why it can't when Resend isn't set up", / disabled=""/.test(markup) && markup.includes("RESEND_API_KEY"));
    const ready = renderToStaticMarkup(createElement(MailPreview, { ...preview!, canSend: true }));
    check("and can be pressed when it is", ready.includes("Send me this one") && !/ disabled=""|RESEND_API_KEY/.test(ready));
  }

  await db.execute(sql`DELETE FROM site_invites WHERE wave_id = 'w97'`);
  await db.execute(sql`DELETE FROM user_settings WHERE user_id = ${U}`);
  if (failures > 0) {
    console.error(`\n${failures} check(s) failed.`);
    process.exit(1);
  }
  console.log("\nAll product-page checks passed.");
});
