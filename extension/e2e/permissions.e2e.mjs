/**
 * The permission model, end to end, against the REAL built extension.
 *
 *   npm run e2e        (builds dist-e2e first)
 *
 * Every check here is something the user can see:
 *
 *   1. One click on the icon opens the panel AND reads the page — on a site
 *      Orbit holds no standing permission for. (Before: a grant wall.)
 *   2. Switching to a tab nobody clicked shows the hint — never the previous
 *      person beside a different page. (Before: the old person stayed.)
 *   3. Clicking the icon on that tab, with the panel already open, reads it.
 *   4. Browsing within the same site keeps following, with no click.
 *   5. Leaving for another site drops the grant, and the panel says so at
 *      once, not when the other site has finished loading.
 *   6. Going back to a tab that was clicked earlier reads it again.
 *   7. Clicking while a page is still being built reads it again when it is done.
 *
 * The build talks to an unreachable API, with no sign-in, on purpose (see
 * build:e2e) — none of this depends on the server, and the test must never
 * touch a real account.
 */
import { once } from "node:events";
import { createServer } from "node:http";
import { dirname, join } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { launchWithExtension } from "./chrome.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const EXTENSION = process.env.E2E_EXTENSION_DIR ?? join(HERE, "..", "dist-e2e");

/** A person page the generic adapter can name, via JSON-LD. */
const personPage = (name, extra = "") => `<!doctype html><html><head><title>${name}</title>
<script type="application/ld+json">{"@type":"Person","name":"${name}","jobTitle":"Engineer"}</script>
</head><body><main><h1>${name}</h1><p>Profile page for the e2e test.</p></main>${extra}</body></html>`;

/** A page that has no name until its image arrives, the way a site built by script does. */
const latePage = (name) => `<!doctype html><html><head><title>Loading</title></head>
<body><main id="main">Loading</main><script>
function build() {
  document.title = ${JSON.stringify(name)};
  document.getElementById("main").innerHTML = "<h1>${name}</h1>";
  const data = document.createElement("script");
  data.type = "application/ld+json";
  data.textContent = JSON.stringify({ "@type": "Person", name: ${JSON.stringify(name)} });
  document.head.append(data);
}
</script><img src="/held" onload="build()"></body></html>`;

const PAGES = {
  "/avery": personPage("Avery Quill"),
  "/blake": personPage("Blake Harrow"),
  "/casey": personPage("Casey Linden"),
  "/slow": personPage("Blake Harrow", '<img src="/held">'),
  "/late": latePage("Dana Moss"),
};

// A page with /held on it keeps loading until the test lets it finish.
const held = [];
function finishLoading() {
  for (const res of held.splice(0)) {
    res.writeHead(200, { "content-type": "image/svg+xml" });
    res.end('<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"/>');
  }
}

const server = createServer((req, res) => {
  if (req.url === "/held") return void held.push(res);
  const body = PAGES[req.url.split("?")[0]];
  res.writeHead(body ? 200 : 404, { "content-type": "text/html" });
  res.end(body ?? "not found");
}).listen(0); // any free port
await once(server, "listening");
const { port } = server.address();

// Two hosts on one server are two ORIGINS — which is what activeTab tracks.
const SITE_ONE = `http://localhost:${port}`;
const SITE_TWO = `http://127.0.0.1:${port}`;
const HINT = "Click the Orbit icon to read this tab";

let failures = 0;
function check(label, ok, detail) {
  console.log(`  ${ok ? "ok  " : "FAIL"} ${label}${!ok && detail ? `\n       panel said: ${JSON.stringify(detail.slice(0, 160))}` : ""}`);
  if (!ok) failures++;
}

const chrome = await launchWithExtension(EXTENSION);
try {
  console.log("1. one click opens the panel and reads the page");
  await chrome.openTab("T", `${SITE_ONE}/avery`);
  await chrome.activate("T");
  check("no panel before the click", (await chrome.panelText()) === null);
  await chrome.clickAction("T");
  let r = await chrome.waitForPanel((t) => t.includes("Avery Quill"));
  check("the panel names the person on the page", r.ok, r.text);
  check("…and shows no grant wall or hint", r.ok && !r.text.includes(HINT), r.text);

  console.log("2. an unclicked tab shows the hint, never the previous person");
  await chrome.openTab("U", `${SITE_TWO}/blake`);
  await chrome.activate("U");
  r = await chrome.waitForPanel((t) => t.includes(HINT));
  check("the panel asks for a click", r.ok, r.text);
  check("…and no longer shows Avery", r.ok && !r.text.includes("Avery Quill"), r.text);

  console.log("3. clicking the icon with the panel already open reads the tab");
  await chrome.clickAction("U");
  r = await chrome.waitForPanel((t) => t.includes("Blake Harrow"));
  check("the panel names Blake", r.ok, r.text);

  console.log("4. browsing within the same site keeps following, no click");
  await chrome.navigate("U", `${SITE_TWO}/casey`);
  r = await chrome.waitForPanel((t) => t.includes("Casey Linden"));
  check("the panel follows to Casey", r.ok, r.text);

  console.log("5. leaving for another site drops the grant");
  await chrome.navigate("U", `${SITE_ONE}/slow`);
  r = await chrome.waitForPanel((t) => t.includes(HINT));
  check("the panel asks for a click again, while that site is still loading", r.ok && held.length > 0, r.text);
  check("…and doesn't keep showing Casey", r.ok && !r.text.includes("Casey Linden"), r.text);
  finishLoading();

  console.log("6. a tab clicked earlier is still readable");
  await chrome.activate("T");
  r = await chrome.waitForPanel((t) => t.includes("Avery Quill"));
  check("back on the first tab, the panel names Avery", r.ok, r.text);

  console.log("7. a page clicked while it is still being built is read again");
  await chrome.openTab("L", `${SITE_ONE}/late`);
  await chrome.activate("L");
  await chrome.clickAction("L");
  // Signed out, "Sign in once" is said only of a page that was read, and "if you know" only of a name on it.
  r = await chrome.waitForPanel((t) => t.includes("Sign in once") && !t.includes("if you know"));
  check("the click reads what is there so far", r.ok, r.text);
  finishLoading();
  r = await chrome.waitForPanel((t) => t.includes("Dana Moss"));
  check("the panel names Dana once the page is done, with no second click", r.ok, r.text);
} finally {
  await chrome.close();
  server.close();
}

if (failures) {
  console.error(`\npermissions e2e: ${failures} check(s) failed`);
  process.exit(1);
}
console.log("\npermissions e2e: all checks passed");
process.exit(0);
