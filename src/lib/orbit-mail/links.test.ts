import assert from "node:assert/strict";
import { test } from "node:test";
import { NextRequest } from "next/server";
import { GET } from "@/app/api/mail/open/route";
import { mailLink, readMailToken } from "@/lib/orbit-mail/links";

test("a link carries its row and the page it opens", () => {
  const url = new URL(mailLink("row-1", "/radar?focus=a b#top"));
  assert.equal(url.pathname, "/api/mail/open");
  assert.equal(url.searchParams.get("to"), "/radar?focus=a b#top");
  assert.equal(readMailToken(url.searchParams.get("t")), "row-1");
  assert.equal(readMailToken("junk"), null);
});

test("a preview has no row, so it links to the page itself", () => {
  const url = mailLink(null, "/radar");
  assert.ok(url.endsWith("/radar"));
  assert.ok(!url.includes("/api/mail/open"));
});

test("opening a link sets the cookie and leaves a clean address", () => {
  const res = GET(new NextRequest(mailLink("row-1", "/radar?focus=a b#top")));
  assert.equal(res.status, 307);
  assert.equal(res.headers.get("cache-control"), "no-store");
  const location = res.headers.get("location")!;
  assert.ok(location.endsWith("/radar?focus=a%20b#top"), location);
  assert.ok(!location.includes("row-1") && !location.includes("t="));
  const cookie = res.headers.get("set-cookie")!;
  assert.match(cookie, /orbit_mail=.*Path=\/api\/presence/i);
  for (const attribute of [/Max-Age=86400/i, /HttpOnly/i, /Secure/i, /SameSite=lax/i]) assert.match(cookie, attribute);
});

test("a path that leaves Orbit opens the dashboard, and a bad token sets nothing", () => {
  for (const to of ["//evil.test", "https://evil.test", "/\\evil.test", ""]) {
    const bad = GET(new NextRequest(`https://o.test/api/mail/open?t=junk&to=${encodeURIComponent(to)}`));
    const location = new URL(bad.headers.get("location")!, "https://o.test");
    assert.equal(location.origin, "https://o.test", to);
    assert.equal(location.pathname, "/dashboard", to);
    assert.equal(bad.headers.get("set-cookie"), null);
  }
});
