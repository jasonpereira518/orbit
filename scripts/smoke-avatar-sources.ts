import assert from "node:assert/strict";
import {
  extractGitHubUsername,
  extractPersonImageFromJsonLd,
  fetchBlueskyAvatarUrl,
  fetchMastodonAvatarUrl,
  fetchPersonalSitePersonImageUrl,
  githubAvatarUrlFromWebsite,
  libravatarAvatarUrl,
  normalizeBlueskyHandle,
  normalizeXHandleForAvatar,
  parseMastodonAcct,
  resolveFreeSocialAvatarCandidateUrl,
  unavatarXUrl,
  type AvatarSourceFetch,
} from "../src/lib/avatar-sources";

function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function htmlResponse(html: string, url = "https://jane.example/"): Response {
  const res = new Response(html, {
    status: 200,
    headers: { "content-type": "text/html; charset=utf-8" },
  });
  Object.defineProperty(res, "url", { value: url });
  return res;
}

async function main() {
  // 1. Libravatar URL uses sha256 + d=404
  assert.equal(
    libravatarAvatarUrl("a".repeat(64)),
    `https://seccdn.libravatar.org/avatar/${"a".repeat(64)}?s=256&d=404`
  );

  // 2. Bluesky normalization & lookup
  assert.equal(normalizeBlueskyHandle("@Alice.Bsky.Social"), "alice.bsky.social");
  assert.equal(normalizeBlueskyHandle("no-dot"), null);
  assert.equal(normalizeBlueskyHandle("bad handle.bsky.social"), null);

  const bskyFetch: AvatarSourceFetch = async (url) => {
    assert.ok(url.includes("public.api.bsky.app"));
    assert.ok(url.includes("actor=alice.bsky.social"));
    return jsonResponse({ avatar: "https://cdn.bsky.app/img/avatar/plain/did:plc:abc/img@jpeg" });
  };
  assert.equal(
    await fetchBlueskyAvatarUrl("@alice.bsky.social", bskyFetch),
    "https://cdn.bsky.app/img/avatar/plain/did:plc:abc/img@jpeg"
  );
  assert.equal(
    await fetchBlueskyAvatarUrl("alice.bsky.social", async () =>
      jsonResponse({ avatar: "http://insecure.example/a.jpg" })
    ),
    null
  );

  // 3. Mastodon parsing & missing.png rejection
  assert.deepEqual(parseMastodonAcct("@Bob@Mastodon.Social"), {
    acct: "bob@mastodon.social",
    host: "mastodon.social",
  });
  assert.equal(parseMastodonAcct("not-an-acct"), null);
  assert.equal(parseMastodonAcct("bob@localhost"), null);

  assert.equal(
    await fetchMastodonAvatarUrl("bob@mastodon.social", async (url) => {
      assert.equal(url, "https://mastodon.social/api/v1/accounts/lookup?acct=bob%40mastodon.social");
      return jsonResponse({
        avatar_static: "https://files.mastodon.social/accounts/avatars/123/bob.png",
      });
    }),
    "https://files.mastodon.social/accounts/avatars/123/bob.png"
  );
  assert.equal(
    await fetchMastodonAvatarUrl("bob@mastodon.social", async () =>
      jsonResponse({ avatar_static: "https://mastodon.social/avatars/original/missing.png" })
    ),
    null
  );

  // 4. GitHub URL extraction skips reserved paths and non-profile URLs
  assert.equal(extractGitHubUsername("https://github.com/octocat"), "octocat");
  assert.equal(extractGitHubUsername("github.com/Octo-Cat/"), "octo-cat");
  assert.equal(extractGitHubUsername("https://github.com/octocat/repo"), null);
  assert.equal(extractGitHubUsername("https://github.com/orgs"), null);
  assert.equal(extractGitHubUsername("https://github.com/features"), null);
  assert.equal(extractGitHubUsername("https://example.com/octocat"), null);
  assert.equal(
    githubAvatarUrlFromWebsite("https://github.com/octocat"),
    "https://github.com/octocat.png?size=400"
  );

  // 5. Personal site JSON-LD Person.image only (rejects generic og:image)
  const ogOnlyHtml = `<html><head><meta property="og:image" content="https://corp.example/logo.png"></head></html>`;
  assert.equal(extractPersonImageFromJsonLd(ogOnlyHtml, "https://corp.example/"), null);

  const personHtml = `<html><head>
    <script type="application/ld+json">
      {"@context":"https://schema.org","@graph":[{"@type":"Person","name":"Jane","image":"/headshot.jpg"}]}
    </script>
  </head></html>`;
  assert.equal(
    extractPersonImageFromJsonLd(personHtml, "https://jane.example/about"),
    "https://jane.example/headshot.jpg"
  );

  assert.equal(
    await fetchPersonalSitePersonImageUrl("https://linkedin.com/in/jane", async () => {
      throw new Error("should not fetch skipped host");
    }),
    null
  );
  assert.equal(
    await fetchPersonalSitePersonImageUrl("http://jane.example", async (url) => {
      assert.equal(url, "https://jane.example/");
      return htmlResponse(personHtml);
    }),
    "https://jane.example/headshot.jpg"
  );

  // 6. X handle Unavatar URL helper
  assert.equal(normalizeXHandleForAvatar("@Jack"), "jack");
  assert.equal(normalizeXHandleForAvatar("invalid-handle!"), null);
  assert.equal(
    unavatarXUrl("@Jack"),
    "https://unavatar.io/x/jack?fallback=false"
  );

  // 7. Resolver preference order: Bluesky -> Mastodon -> GitHub -> personal site
  const orderHit = await resolveFreeSocialAvatarCandidateUrl(
    {
      blueskyHandle: "alice.bsky.social",
      website: "https://github.com/octocat",
    },
    bskyFetch
  );
  assert.equal(orderHit, "https://cdn.bsky.app/img/avatar/plain/did:plc:abc/img@jpeg");

  const ghFallback = await resolveFreeSocialAvatarCandidateUrl(
    {
      blueskyHandle: null,
      mastodonAcct: null,
      website: "https://github.com/octocat",
    },
    async () => {
      throw new Error("should not hit network for github URL derivation");
    }
  );
  assert.equal(ghFallback, "https://github.com/octocat.png?size=400");

  console.log("smoke-avatar-sources: OK");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
