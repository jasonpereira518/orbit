# Orbit browser extension

Click the Orbit icon beside someone's page and a side panel answers three
questions: **do I already know this person, what do I know about them, and what
should I say?** Beside any other page it shows Home: what's due today, the
people you touched lately, and a search for anyone in your orbit.

This is a separate project from the Next app, with its own `package.json` and
lockfile. It is deliberately not an npm workspace, so `npm ci` at the repo root
(which is what Vercel runs) never pulls Vite and `@crxjs` into the deployment.

## Setup

```bash
npm install
npm run build
```

`npm run build` always builds for the live app: it reads `.env.production`,
which is committed. See [Loading a copy by hand](#loading-a-copy-by-hand) for
what to do with the result.

To work on the panel against a local Orbit:

```bash
cp .env.example .env      # then fill in the values below
npm run build:inject      # the script that reads pages; again after changing src/inject
npm run dev
```

### `dev` and `build` write to the same `dist/`

This trips everyone once. `npm run dev` does **not** bundle the panel. It writes
a `dist/` whose panel page loads from the Vite dev server, so the panel only
works while that server is running. Stop the server and clicking the icon gives:

> Cannot connect to http://localhost:5173/src/panel/index.html. Make sure Vite
> is running, then reload the extension.

That is not a broken build. It's the dev version with nothing behind it. Run
`npm run build` to overwrite `dist/` with a self-contained one, then press the
reload arrow on Orbit's card in `chrome://extensions`.

### Environment

| Variable | Purpose |
| --- | --- |
| `VITE_ORBIT_APP_URL` | The Orbit deployment to talk to. Also becomes a host permission. |
| `VITE_CLERK_PUBLISHABLE_KEY` | Clerk key for that same deployment. The panel shares the web app's session through Clerk's `syncHost`, the address whose cookie holds it: `VITE_CLERK_FRONTEND_API` with a `pk_live_` key, `VITE_ORBIT_APP_URL` with any other. |
| `VITE_CLERK_FRONTEND_API` | Clerk's address for that deployment. Required for production builds. The panel looks for the session there, and it becomes a host permission: without it sign-in never completes. |
| `VITE_EXTENSION_KEY` | Public key that pins the extension ID (see [Pinning the extension ID](#pinning-the-extension-id)). |
| `VITE_ORBIT_DEV_SECRET` | `npm run dev` only. Sent as `x-orbit-dev-secret` so the panel can talk to a dev server that has no Clerk session. Must match `EXTENSION_DEV_SECRET` in the app. |

## Checks

| Command | Checks |
| --- | --- |
| `npm test` | The panel, its state and the click handler, with no browser and no server |
| `npm run typecheck` / `npm run lint` | The usual |
| `npm run e2e` | What one click may read, in real Chrome |
| [`docs/release-check.md`](docs/release-check.md) | What only a person in real Chrome can see, before every release |

`npm run e2e` builds into `dist-e2e/` and needs Google Chrome. It opens a second
Chrome with an empty profile, off to the side of the screen, and never signs in
or talks to an Orbit server. Set `CHROME_PATH` if Chrome isn't in the usual macOS
place. [`docs/permission-spike.md`](docs/permission-spike.md) has the
measurements behind it.

`npm run preview:design` shows every screen side by side on an ordinary web page,
with made-up people.

## Loading a copy by hand

1. **The server comes first.** The panel needs an Orbit that has the routes it
   calls (`src/app/api/extension/`), so deploy the app before you load a panel
   that uses new ones. To see whether they are live, open
   `<app>/api/extension/home` in a private window: "Not signed in to Orbit" means
   yes, a "not found" page means not yet.
2. `npm run build`.
3. In `chrome://extensions`, turn on Developer mode, press **Load unpacked** and
   choose `dist/`, or a copy of it somewhere no cleanup will touch.
4. The ID on Orbit's card should be `fejfkcfknmjojkmemacbgnddnmjgcmbo`. Two lists
   can keep it from being used signed in. Both take it as `chrome-extension://<id>`:
   - **Clerk's allowed origins:** `allowed_origins` on the production instance, set
     through Clerk's Backend API. The ID must be there. Without it Clerk refuses the
     panel, which says "Orbit can't be reached".
   - **`EXTENSION_ORIGIN`** in the app's production environment. If it is set without
     this ID, Orbit refuses the session. The panel then says "Orbit didn't accept your
     sign-in" and, below it, "Orbit answered: “Not signed in to Orbit”". Signing in
     again doesn't help. (An account that is suspended or waiting for an invitation
     gets the same line with that answer instead.) Not set at all, it refuses nobody.
     Setting it replaces the check for every sign-in to Orbit, not only the panel's:
     first read [what else must be right](#pinning-the-extension-id).

   The first can also be checked from outside. This answers `origin_invalid` if the
   ID is missing, and 200 if it is there:

   ```bash
   curl -i -H "Origin: chrome-extension://<id>" "<VITE_CLERK_FRONTEND_API>/v1/client?_is_native=1"
   ```

   Don't use `/v1/environment` for it: that answer is cached, and is the same 200
   for any ID.
5. Sign in to Orbit in the same Chrome, then click the Orbit icon. The panel uses
   that session. One that was already open doesn't notice a sign-in by itself. The
   click makes it look, and so does **I've signed in**, and neither touches what you
   have typed. Closing the panel and opening it again always works, but that drops it.

A copy loaded this way never updates itself. Put the new files in the same folder
and press the reload arrow on Orbit's card.

## Release

Everything a store build needs is in `.env.production`. Nothing in it is secret
(see its header). `manifest.config.ts` refuses the build if a value is missing or
points at localhost, and `npm run zip` checks the result again before packaging.

1. Bump the version, plain x.y.z, in `package.json` and its lockfile:
   `npm version <x.y.z> --no-git-tag-version`. The manifest and the zip's name
   both come from it.
2. If the wire contract changed, deploy the app first.
3. Go through [`docs/release-check.md`](docs/release-check.md) with a copy loaded
   by hand.
4. `npm run zip` writes `release/orbit-<version>.zip`, which is what the Chrome
   Web Store takes.

### Pinning the extension ID

Chrome works out an extension's ID from a public key. Without one, a copy loaded
by hand gets an ID from the path of its folder. The ID matters because Clerk refuses
an extension whose address isn't in its allowed origins. Once `EXTENSION_ORIGIN` is
set, so does the server, and that is an exact match.

- **A copy loaded by hand** has a fixed ID. `VITE_EXTENSION_KEY` in
  `.env.production` is the public key, and it goes into `dist/manifest.json`.
- **The store will give a different one.** It takes no `key` in the manifest, so
  the zip leaves it out. Keeping this ID would need the matching private key,
  `key.pem`, and that is lost.

So after the first upload, and before anyone is sent to the store version, these
must follow the new ID:

| Where | What |
| --- | --- |
| `VITE_EXTENSION_KEY` in `.env.production` | The item's public key, from the store's dashboard. Copies loaded by hand then get the store's ID too. |
| `EXTENSION_ORIGIN` in the app's production environment | `chrome-extension://<new id>`. It takes a comma-separated list, so the old ID can stay while copies of it are in use. Setting it replaces Clerk's own origin check for every sign-in to Orbit: keep `APP_BASE_URL` right, and don't set it on previews. |
| Clerk's allowed origins | `chrome-extension://<new id>` |

`NEXT_PUBLIC_EXTENSION_URL` in the app is the store page's address. Until it is
set, Orbit sends nobody to the store, so set it last.

Deploy the app again after changing `EXTENSION_ORIGIN` or
`NEXT_PUBLIC_EXTENSION_URL`: a deployment keeps the values it was built with.

### Bundle size, for the curious reviewer

`dist/` looks large for what the panel does. Two deliberate reasons:
`@clerk/chrome-extension` always emits Clerk's full UI as lazy-loaded chunks
(the panel uses only `ClerkProvider`, `useAuth` and `useClerk`, so they are never
fetched, but they ship in the package), and sourcemaps are included on purpose: the Chrome
Web Store forbids *obfuscation*, not minification, and maps let a reviewer read
exactly what runs. Swapping to Clerk's headless client would shed the chunks but
lose the `syncHost` session sharing.

## Architecture

```
click on the icon ──► service worker: opens the panel, notes which tab was clicked

side panel (React + Clerk) ──fetch──► <app>/api/extension/*
  └─ chrome.scripting.executeScript
       └─ inject/extract.js (IIFE, no deps)
            └─ site adapter → PageContext
```

The panel stays open while you browse, one per window. The service worker holds
no state and reads nothing.

### When it reads a page

Only while the panel is open, only the tab beside it, and only when one of these
is true:

- **You clicked the icon on that tab,** or pressed its shortcut (`⇧⌘O`, or
  `Ctrl+Shift+O`; Chrome lets people change it). This works on any page Chrome
  lets extensions read. It lasts until the tab leaves that site, so the panel
  keeps up as you move from page to page there.
- **The site is switched on** in the panel's Settings. The panel then reads each
  page there as you arrive, with no click. The choices are LinkedIn, X, Gmail,
  GitHub, Luma and Partiful. All are off to begin with, and the same switch turns
  one off again. Chrome asks the first time one goes on. After that it usually
  doesn't, because it remembers that you allowed it.

**Orbit's own pages are never read,** clicked or not. Chrome would allow it, since
the panel needs that address to talk to Orbit, but the panel leaves them alone and
shows Home.

Beside any other tab Chrome doesn't even say what the page is. The panel shows
Home, and asks for a click. (The exception is a tab at Clerk's own address, which
the panel needs for signing in: it would read that one without a click.)

If you have typed something and not saved it (except words in Home's search box), the
panel stays with it when the tab changes, says another page is waiting, and moves on
once you save or discard. If you are signed out meanwhile, it stays too: sign in
again, click the icon, and save.
If another account signs in instead, the text and the page it is about are put out of
sight. A line says there is unsaved text from another account, and offers only
**Discard**. When the first account is back, everything is as it was.

### What happens then

1. **The page is read,** in the browser. The name and photo go straight into the
   band at the top. With nobody signed in it stops here, and nothing of the page is
   sent. The click only makes the panel ask Clerk whether you have signed in since.
2. **`/resolve`** says whether you know them. It is a database lookup with no AI, and
   it doesn't get the page's text. The first answer waits only for that and for `/me`
   (who is signed in, kept for five minutes). On a page about someone, `/parse` goes
   out beside them, and nothing waits for it: AI reads the page's text into fields the
   page's own markup didn't give.
3. **`/starters`** replaces the first suggestions of what to say with AI-written
   ones, for accounts with AI on, when the page is about someone.

**The URL is more durable than any DOM node.** If every selector in the LinkedIn
adapter breaks, `/in/<slug>` still finds a known contact, and the panel falls
back to "we know who this is, we just can't show their headline."

### What it does on a page, and what it sends

It reads what the browser has already drawn. It adds nothing to the page, opens
no other page, and doesn't expand "see more" or turn pages. A page that was still
loading when you clicked is read once more when it finishes.

There is one exception, and it has its own button: **Sync connection photos**, on
LinkedIn's connections list, scrolls that list and presses "Show more results"
until it reaches the end or you press Stop.

When you are signed in, each read sends Orbit the page's address and the details it
found: a name, a headline, an email address, whatever the page gives.

**The page's text goes along only when the page is about someone:** up to 10,000
characters, or what you have selected instead. For an account with AI on, it goes on to
an AI provider. These pages count:

- a profile, a post or a message thread on LinkedIn, and a profile or a post on X
- a conversation in Gmail, but there only text you have selected
- on any other site, a page that links to a LinkedIn profile, that says in its markup
  whom it is about, or that has a name together with an X or email address
- with AI on, any page Orbit finds to be about one of your contacts

Adding someone, **Update Orbit** and saving a description send the page once more, text
included.

A read of any other page sends none of its text, selected or not. So the names on
LinkedIn's list pages (your connections, the people search) and the guests on an event's
page on Luma or Partiful stay in the browser. Only **Save** on a guest list sends Orbit
the guests (400 at most), and **Log** on your connections the people you ticked.

A list on a page that does count is part of its text and goes where that goes:
someone's followers on X, a team page that links to a LinkedIn profile.

On LinkedIn two more things happen:

- **Photos.** Each read also sends the profile photos already on screen, at most
  50, with the profile each belongs to. Orbit uses them only for people already
  in your contacts. Your connections page is no exception.
- **Posts in the feed** are read only when you press **Scan this page for people
  I know**. The authors' profile links go to Orbit first, and then only the posts
  by people you know. Someone's own activity page is different: it is a page about
  them, so the posts on it are part of the text an ordinary read sends.

### What Orbit keeps

- **What you save:** people, notes, follow-ups, an event's guests, and posts in
  Radar.
- **LinkedIn photos of people already in your contacts,** when Orbit has none that
  works. An ordinary read is enough for that. **Sync connection photos** with "Also
  refresh existing photos" ticked replaces photos that work too, but never one you
  uploaded.
- **The AI's answers about a page.** They are used again for a week when the same
  page is read, and deleted after about 14 days. They can hold details of someone
  you never saved.
- **Usage records:** the extension's version, when it was first and last used, and
  which actions were used on which kind of site. Never a name, an address or a
  note.

The page's text itself isn't kept.

### Permissions

| Permission | Why |
| --- | --- |
| `activeTab` | The tab you clicked the icon on, and no other. |
| `scripting` | Reads the page there, and on the sites you have switched on. |
| `sidePanel` | The panel. |
| `storage` | Clerk's session cache, a marker that the extension was just installed, and passing a click from the service worker to the panel. |
| `cookies` | Clerk's `syncHost` reads the cookie that holds your Orbit session: at Clerk's address on the live site, at the app's in development. It reaches only the hosts below. |
| Host permissions | The Orbit app and its Clerk address, to talk to them. A development build also has Clerk's development servers (`*.clerk.accounts.dev`). |
| Optional host permissions | The sites in Settings. Asked for one at a time, when you turn a switch on. |

There are no declared content scripts, so installing shows no "read your data on
linkedin.com" warning. The optional sites add none either: Chrome asks about each
one the first time it is turned on.

## Keeping in sync with the app

These mirror something elsewhere. Only the tokens have a check that catches it if
they drift:

- `linkedinSlug` and `xHandle` in `src/inject/dom/url.ts` must give the same
  answers as `linkedinSlug` and `normalizeXHandle` in the app's
  `src/lib/duplicates.ts`. If they don't, the extension says "new to your orbit"
  about someone the user has known for years.
- `src/styles/tokens.css` is generated from the app's `src/app/theme.css`.
  `npm run tokens:sync` regenerates it. `npm run check:tokens` runs in every
  build and fails if it has drifted.
- `KNOWN_SITES` in `src/lib/permissions.ts` and `optional_host_permissions` in
  `manifest.config.ts` must list the same sites.

The wire contract is imported straight from the app (`@contract` is
`src/lib/extension/contract.ts`). It is types, which disappear in the build, and
one number: `EXTENSION_CONTRACT_VERSION`. Raise it when the panel needs something
new from the server. A copy built with a lower number than the server's shows "A
newer Orbit extension is ready".

## Scripts

| Command | Does |
| --- | --- |
| `npm run dev` | Vite dev server; the panel updates as you edit |
| `npm run build` | Token check, then the script that reads pages, then the panel, into `dist/` |
| `npm test` | Unit tests |
| `npm run e2e` | Builds `dist-e2e/` and runs the permission checks in real Chrome |
| `npm run typecheck` / `npm run lint` | The usual |
| `npm run preview:design` | Every screen on one web page, with made-up people |
| `npm run tokens:sync` | Regenerate `tokens.css` from the app |
| `npm run zip` | Build, check and package `release/orbit-<version>.zip` |
