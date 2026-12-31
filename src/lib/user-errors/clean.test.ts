import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { DrizzleQueryError } from "drizzle-orm/errors";
import { cleanCause, plainWords, problemKey } from "./clean";

const NOTE = "Lunch with Priya Raman, who wants to leave Stripe";
const PERSONAL = ["Priya", "Raman", "Stripe", "Ada", "Lovelace", "example", "555"];

function holdsNothingPersonal(text: string) {
  assert.deepEqual(PERSONAL.filter((word) => text.includes(word)), [], text);
}

function named(name: string, message: string, cause?: unknown): Error {
  return Object.assign(new Error(message, cause === undefined ? undefined : { cause }), { name });
}

/** What Neon's driver throws under Drizzle's error. */
function driverError(message = 'duplicate key value violates unique constraint "contacts_user_email_uidx"') {
  return Object.assign(named("NeonDbError", message), { code: "23505", detail: `Key (note)=(${NOTE}) already exists.` });
}

describe("cleanCause", () => {
  it("keeps the name and the message", () => {
    assert.equal(cleanCause(new TypeError("fetch failed")), "TypeError: fetch failed");
  });

  it("hides a note, a name and an email address in quotes", () => {
    holdsNothingPersonal(cleanCause(new Error(`Could not save "${NOTE}" for 'Ada Lovelace' at "ada@example.com"`)));
    assert.equal(cleanCause(new Error("No match for `Ada Lovelace`, “Ada” or ‘Ada’")), "Error: No match for “…”, “…” or “…”");
  });

  it("hides them as the values of a failed query, and keeps the driver's reason", () => {
    const sql = `insert into "contacts" ("id", "user_id", "full_name") values ($1, $2, $3) returning ${"x".repeat(400)}`;
    const cause = cleanCause(new DrizzleQueryError(sql, [NOTE, "Ada Lovelace", "ada@example.com"], driverError()));
    holdsNothingPersonal(cause);
    assert.equal(
      cause,
      `Error: Failed query: ${sql.slice(0, 120)}… ← NeonDbError: duplicate key value violates unique constraint "contacts_user_email_uidx"`
    );
  });

  it("reads a failed query inside another message", () => {
    const query = new DrizzleQueryError(`select "id" from "contacts" where "full_name" = $1`, [NOTE], driverError());
    const cause = cleanCause(new Error(`Sync stopped: ${query.message}`));
    assert.equal(cause, `Error: Sync stopped: Failed query: select "id" from "contacts" where "full_name" = $1`);
  });

  it("hides the text in a query's SQL and keeps the names of its columns", () => {
    const sql = `update "notes" set "body" = 'Ada''s "secret" note', "x" = '' where "Ada Lovelace" = $1 and "kind" = 'Priya`;
    assert.equal(
      cleanCause(new Error(`Failed query: ${sql}`)),
      `Error: Failed query: update "notes" set "body" = “…”, "x" = “…” where “…” = $1 and "kind" = “…”`
    );
  });

  it("leaves out the fields a driver puts the row in", () => {
    assert.equal(
      cleanCause(driverError()),
      'NeonDbError: duplicate key value violates unique constraint "contacts_user_email_uidx"'
    );
  });

  it("keeps the names of things in the code", () => {
    for (const message of [
      "Cannot read properties of undefined (reading 'fullName')",
      'violates unique constraint "contacts_user_email_uidx"',
      'null value in column "email" of relation "contacts" violates not-null constraint',
      "undefined is not an object (evaluating 'e.contact.fullName')",
      "Set `GOOGLE_CLIENT_ID` first",
    ]) {
      assert.equal(cleanCause(new Error(message)), `Error: ${message}`);
    }
  });

  it("hides the text inside a piece of code", () => {
    for (const code of [`'find("Ada")'`, `"find('Ada')"`, `'people["Ada Lovelace"].id'`]) {
      assert.equal(cleanCause(new Error(`null is not an object (evaluating ${code})`)), "Error: null is not an object (evaluating “…”)");
    }
  });

  it("does not take a file's name for the name of a column", () => {
    assert.equal(cleanCause(new Error('Could not open "ada_lovelace_cv.pdf"')), "Error: Could not open “…”");
  });

  it("takes no apostrophe for a quote", () => {
    for (const message of [
      "Couldn't reach it, and it isn't there",
      "The users' list didn’t load, and the others’ did",
      "Orbit’s and Ada's",
    ]) {
      assert.equal(cleanCause(new Error(message)), `Error: ${message}`);
    }
    assert.equal(cleanCause(new Error("It isn't in 'Ada's notes' or “Priya”'s list")), "Error: It isn't in “…” or “…”'s list");
  });

  it("hides a value over several lines, with other quotes and its own kind inside", () => {
    for (const value of [
      `"Lunch\nwith 'Priya' and “Ada”"`,
      `'Lunch with "Priya"\n\nand Ada'`,
      `“Ada said “hello” to Priya”`,
      `"Ada "the great" Lovelace"`,
      `'the users' notes about Ada'`,
      `"a 5" photo of Ada"`,
    ]) {
      assert.equal(cleanCause(new Error(`Could not save ${value} now`)), "Error: Could not save “…” now");
    }
  });

  it("hides the rest of a message whose quote never closes", () => {
    assert.equal(cleanCause(new Error(`Could not save "Lunch with Ada, isn't it`)), "Error: Could not save “…”");
    assert.equal(cleanCause(new Error("Could not save “Lunch with Ada and 'Priya'")), "Error: Could not save “…”");
    assert.equal(cleanCause(new Error(`Could not save "Ada`, { cause: new Error("socket closed") })), "Error: Could not save “…” ← Error: socket closed");
  });

  it("hides a long text whose end is not read, whatever marks are in it", () => {
    // An inch mark and a quote before a symbol both look like the end of the quote they are in.
    const long = (inch: string, quoted: string) =>
      `Ada is 6'2${inch} tall and Priya is leaving. A ${quoted} "Great" {offer} for Raman. ${"We talked about the roadmap. ".repeat(90)}`;
    const note = long('"', '"$5M"');
    const said = "Streamable HTTP error: Error POSTing to endpoint: ";
    for (const [body, start] of [
      [{ note }, "{"],
      [{ people: [{ id: 1 }], note }, "{"],
      [[note, "Ada"], "["],
      [[{ id: 1 }, note], "[{"],
    ] as const) {
      const text = said + JSON.stringify(body);
      assert.equal(cleanCause(new Error(text)), `Error: ${said}${start}“…”`);
      assert.equal(plainWords(text), `${said}${start}“…”`);
    }
    for (const quoted of [`"${note}"`, `'${note}'`, `“${long("”", "“$5M”")}”`]) {
      const text = `Could not save ${quoted} now`;
      assert.equal(cleanCause(new Error(text)), "Error: Could not save “…”");
      assert.equal(plainWords(text), "Could not save “…”");
    }
  });

  it("hides a list from a provider, with escaped quotes in it", () => {
    const body = JSON.stringify([`Ada is 6'2" tall, a "Great" hire, and Priya is leaving`, "Raman"]);
    assert.equal(cleanCause(new Error(`Refused: ${body} at once`)), "Error: Refused: [“…”,“…”] at once");
    const query = JSON.stringify(["Failed query: select 1\nparams: Ada"]);
    assert.equal(cleanCause(new Error(query)), "Error: [“…” Failed query: select 1");
    assert.equal(cleanCause(new Error(String.raw`Could not save \"Ada\" now`)), String.raw`Error: Could not save \“…” now`);
  });

  it("hides the piece of the text that JSON.parse quotes", () => {
    for (const text of ["Ada Lovelace", '{"name": "Ada" Lovelace, "x": 1, "y": 2}', '["Priya", "Ada" "Raman"]']) {
      let thrown: unknown;
      try {
        JSON.parse(text);
      } catch (err) {
        thrown = err;
      }
      holdsNothingPersonal(cleanCause(thrown));
    }
  });

  it("hides email addresses, phone numbers, web addresses and tokens in no quotes", () => {
    for (const personal of [
      "ada.lovelace@example.com",
      "josé.ruiz@example.com",
      "ada%40example.com",
      "+1 (415) 555-0134",
      "4155550134",
      "415.555.0134",
      "415-555-0134x123",
      "(415) 555-0134ext.123",
      "020 7946 0958",
      "https://www.linkedin.com/in/ada-lovelace",
      "https://ada-lovelace.example/notes/private?share=1",
      "webcal://p01.icloud.com/published/2/Ada",
      "www.adalovelace.com",
      "linkedin.com/in/ada-lovelace",
      "adalovelace.com",
      "ya29.a0AfB_byC1dEfGh2IjKlMn3OpQrSt4UvWxYz5AbCdEfGhIjKl",
    ]) {
      const cause = cleanCause(new Error(`Could not reach ${personal} in time`));
      assert.match(cause, /^Error: Could not reach (?:\S*\[(?:email|number|address|token|redacted)\]) in time$/, personal);
      assert.doesNotMatch(cause, /ada|jos|415|7946|icloud/i, personal);
    }
    assert.equal(cleanCause(new Error("getaddrinfo ENOTFOUND ada.example")), "Error: getaddrinfo ENOTFOUND [address]");
  });

  it("hides the hosts in a certificate's error, unless they are a service's", () => {
    const refused = (host: string, names: string) =>
      `Hostname/IP does not match certificate's altnames: Host: ${host}. is not in the cert's altnames: ${names}`;
    assert.equal(
      cleanCause(new Error(refused("adalovelace.dev", "DNS:*.priya.dev, DNS:raman.io"))),
      `Error: ${refused("[address]", "DNS:[address], DNS:[address]").replace("].", "]")}`
    );
    const service = refused("api.notion.com", "DNS:api.stripe.com");
    assert.equal(cleanCause(new Error(service)), `Error: ${service}`);
  });

  it("keeps ids, dates, statuses, versions and services", () => {
    for (const message of [
      "Contact 12345678-1234-4123-8123-123456789012 not found after 3 tries",
      "Sync of user_2abCdEfGhIjKlMnOpQrStUvWxYz1 answered HTTP 502",
      "No row for 2026-12-31 at 2026-12-31T10:20:30.123Z",
      "connect ECONNREFUSED 127.0.0.1:5432",
      "getaddrinfo ENOTFOUND api.notion.com",
      "err.message is not a function in node_modules/next/dist/server.js",
      "gemini-2.5-flash and/or application/json",
    ]) {
      assert.equal(cleanCause(new Error(message)), `Error: ${message}`);
    }
  });

  it("follows three causes and stops at a loop", () => {
    const chain = named("A", "one", named("B", "two", named("C", "three", named("D", "four", named("E", "five")))));
    assert.equal(cleanCause(chain), "A: one ← B: two ← C: three ← D: four");
    const loop = named("A", "one");
    loop.cause = named("B", "two", loop);
    assert.equal(cleanCause(loop), "A: one ← B: two");
    assert.equal(cleanCause(new Error("one", { cause: "about 'Ada'" })), "Error: one ← about “…”");
    assert.equal(cleanCause(new Error("one", { cause: null })), "Error: one");
  });

  it("says what was thrown when it is no error, and none of its fields but two", () => {
    assert.equal(cleanCause("text about 'Ada'"), "text about “…”");
    assert.equal(cleanCause({ code: 5 }), "Object (code 5)");
    assert.equal(cleanCause({ code: "rate_limited", status: 429, message: NOTE }), "Object (code rate_limited, status 429)");
    assert.equal(cleanCause({ code: "Ada Lovelace", status: { note: NOTE } }), "Object");
    assert.equal(cleanCause(new Response(NOTE, { status: 503 })), "Response (status 503)");
    assert.equal(cleanCause(Object.create(null)), "Object");
    assert.equal(cleanCause(new DrizzleQueryError("select 1", [NOTE], { code: "23505", detail: NOTE } as never)), "Error: Failed query: select 1 ← Object (code 23505)");
    assert.equal(cleanCause(undefined), "undefined");
    assert.equal(cleanCause(null), "null");
    assert.equal(cleanCause(404), "404");
  });

  it("names an error that has no message, with its code", () => {
    assert.equal(cleanCause(new RangeError("")), "RangeError");
    assert.equal(cleanCause(Object.assign(new AggregateError([]), { code: "ECONNREFUSED" })), "AggregateError (code ECONNREFUSED)");
  });

  it("never throws, whatever was thrown", () => {
    const failing = () => {
      throw new Error(NOTE);
    };
    const revoked = Proxy.revocable({}, {});
    revoked.revoke();
    const withField = (field: string, descriptor: PropertyDescriptor) => Object.defineProperty(new Error("one"), field, descriptor);
    for (const [thrown, cause] of [
      [withField("name", { value: Symbol("Ada") }), "Error: one"],
      [withField("name", { value: undefined }), "Error: one"],
      [withField("name", { value: "Ada Lovelace" }), "Error: one"],
      [withField("message", { value: undefined }), "Error"],
      [withField("message", { value: { toString: failing } }), "Error"],
      [withField("name", { get: failing }), "Unreadable error"],
      [withField("message", { get: failing }), "Unreadable error"],
      [withField("cause", { get: failing }), "Error: one"],
      [{ get code() { return failing(); } }, "Unreadable error"],
      [{ constructor: { name: Symbol("Ada") } }, "Object"],
      [{ constructor: { name: "Ada Lovelace" } }, "Object"],
      [revoked.proxy, "Unreadable error"],
      [new Error("one", { cause: revoked.proxy }), "Error: one ← Unreadable error"],
      [Symbol("one"), "Symbol(one)"],
    ] as const) {
      assert.equal(cleanCause(thrown), cause);
    }
  });

  it("stores nothing the database refuses", () => {
    assert.equal(cleanCause(new Error("a\u0000b\n\n\tc")), "Error: a b c");
    assert.ok(cleanCause(new Error(`x${"😀".repeat(600)}`)).isWellFormed());
    assert.ok(plainWords("😀".repeat(300)).isWellFormed());
  });

  it("answers in 1 to 500 characters, and fast", () => {
    const million = 1_000_000;
    const started = performance.now();
    for (const thrown of [undefined, null, "text", { code: 5 }, new Error(), new Error("x".repeat(million))]) {
      const { length } = cleanCause(thrown);
      assert.ok(length >= 1 && length <= 500, String(length));
    }
    assert.ok(performance.now() - started < 100, `${performance.now() - started} ms`);
  });

  it("stays fast on text made to slow a pattern down", () => {
    for (const piece of ["Failed query: ", "Failed query: '", "\"", "'", "“", "a'", " '", "{\"", "1 ", "a.", "a@", "a_", "http://", "Unexpected token ", " ", "(ref ", "%3F", "cookie="]) {
      const text = piece.repeat(Math.ceil(1_000_000 / piece.length));
      const started = performance.now();
      cleanCause(new Error(text, { cause: new Error(text) }));
      plainWords(text);
      problemKey("test", text);
      const took = performance.now() - started;
      assert.ok(took < 250, `${JSON.stringify(piece)} took ${took} ms`);
    }
  });

  it("keeps no half of what it cuts in two", () => {
    // Everything before the address collapses, so the cut would show.
    const text = `Could not write to${" ".repeat(1_960)}`;
    for (let extra = 0; extra < 60; extra++) {
      const cause = cleanCause(new Error(`${text}${" ".repeat(extra)}ada.lovelace@example.com ${"y".repeat(3_000)}`));
      assert.doesNotMatch(cause, /ada|love/, cause);
    }
  });
});

describe("plainWords", () => {
  it("hides what is in quotes", () => {
    assert.equal(plainWords("Couldn’t send to “Ada Lovelace”"), "Couldn’t send to “…”");
    assert.equal(plainWords("That’s in “ada_lovelace”’s list — try again?"), "That’s in “…”’s list — try again?");
  });

  it("drops a stored reference", () => {
    assert.equal(plainWords("Couldn’t import that file (ref 1a2b3c4d)"), "Couldn’t import that file");
  });

  it("hides an address and a number", () => {
    assert.equal(plainWords("ada@example.com or +1 415 555 0134 isn’t one of your contacts"), "[email] or [number] isn’t one of your contacts");
  });

  it("hides the contact that a draft or an add was refused over", () => {
    const name = "Ada Lovelace";
    const address = "ada@example.com";
    for (const words of [
      `This draft is attached to “${name}” but addressed to ${address}. Confirm the address to send.`,
      `“${name}” is already in your contacts`,
    ]) {
      const cleaned = plainWords(words);
      assert.ok(!/ada|lovelace/i.test(cleaned), cleaned);
    }
  });

  it("stops at 200", () => {
    assert.equal(plainWords("word ".repeat(100)).length, 200);
    assert.equal(plainWords(""), "");
  });
});

describe("problemKey", () => {
  const key = (cause: string, place = "action.contacts.save") => problemKey(place, cause);
  const contact = (id: string, tries: number) => `Error: Contact ${id} not found after ${tries} tries`;
  const one = contact("1f0c9a3e-5b7d-4c21-9e8f-0a1b2c3d4e5f", 3);

  it("is 16 hex characters", () => {
    assert.match(key(one), /^[0-9a-f]{16}$/);
  });

  it("is the same whatever the ids and numbers", () => {
    assert.equal(key(one), key(contact("c4d5e6f7-1a2b-4c3d-8e9f-a0b1c2d3e4f5", 12)));
    assert.equal(key("Sync of user_2abCdEfGhIjKlMnOpQrStUvWxYz1"), key("Sync of user_2zYxWvUtSrQpOnMlKjIhGfEdCbA9"));
    assert.equal(key("Request req_011CSHoEeqs5C35K2UUqR7Fy"), key("Request req_011CTabcd9efGhIjKlMnOpQr"));
    assert.equal(key("Job deadbeef01"), key("Job 12345678"));
    assert.equal(key(cleanCause(new Error("Took 999999 ms"))), key(cleanCause(new Error("Took 1000000 ms"))));
  });

  it("differs for another place and another message", () => {
    assert.notEqual(key(one), key(one, "action.contacts.merge"));
    assert.notEqual(key(one), key("Error: Event not found"));
    assert.notEqual(key('constraint "contacts_user_email_uidx"'), key('constraint "contacts_user_phone_uidx"'));
    assert.notEqual(problemKey("a", "b c"), problemKey("a b", "c"));
  });

  it("differs for another status or code, and for no other number", () => {
    for (const said of ["HTTP 401", "status 401", "status: 401", "status code 401", "statusCode=401", "code 401", "code -401", "React error #401"]) {
      const cause = `Error: Stopped with ${said} after 3 tries`;
      assert.notEqual(key(cause), key(cause.replace("401", "500")), said);
      assert.equal(key(cause), key(cause.replace("3 tries", "12 tries")), said);
    }
    assert.notEqual(key("Object (code 5)"), key("Object (code 7)"));
    for (const [a, b] of [
      ["Took 401 ms", "Took 500 ms"],
      ["Postcode 27514", "Postcode 27599"],
      ["error on line 12", "error on line 31"],
      ["code 1f0c9a3e-5b7d-4c21-9e8f-0a1b2c3d4e5f", "code 24d5e6f7-1a2b-4c3d-8e9f-a0b1c2d3e4f5"],
      ["status 2026-12-30", "status 2026-12-31"],
    ]) {
      assert.equal(key(a), key(b), a);
    }
  });

  it("differs for another refusal, whether or not a word says that it is a status", () => {
    for (const cause of [
      "Error: Google Calendar 403 PERMISSION_DENIED insufficientPermissions",
      "Error: Google Calendar 403",
      "Error: Google Calendar refused the event (403)",
      "Error: Token refresh failed: 403 invalid_grant",
      "Error: Drive returned 403 ← TypeError: fetch failed",
      "Error: speech-token-403",
    ]) {
      assert.notEqual(key(cause), key(cause.replace("403", "500")), cause);
    }
    for (const [a, b] of [
      ["Import of 412 people stopped", "Import of 430 people stopped"],
      ["Took 412ms", "Took 498ms"],
      ["Stopped at line 412", "Stopped at line 498"],
      ["Read 412/600", "Read 498/600"],
      ["Read 1,412 rows", "Read 1,498 rows"],
      ["Sent 2026-12-30T10:00:00.412Z", "Sent 2026-12-30T10:00:00.498Z"],
      ["Google Calendar 399", "Google Calendar 600"],
    ]) {
      assert.equal(key(a), key(b), a);
    }
  });

  it("differs for another status in front of any words, as the AI providers write it", () => {
    for (const cause of [
      "Error: 500 status code (no body)",
      "BadRequestError: 500 messages: at least one message is required",
      "500 upstream connect error",
      "Error: Couldn’t read the note ← InternalServerError: 500 status code (no body)",
      "Error: Google answered 500 while listing calendars",
      "Error: Google answered 500 again after 3 tries",
    ]) {
      assert.notEqual(key(cause), key(cause.replace("500", "503")), cause);
    }
    assert.notEqual(key("NotFoundError: 404 model not found"), key("NotFoundError: 400 model not found"));
  });

  it("is the same however many of a thing there were", () => {
    for (const counted of ["people", "contacts", "rows", "row", "files", "messages", "tries", "characters", "tokens", "bytes", "KB", "MB", "ms", "s", "seconds", "minutes", "more", "of 600"]) {
      const cause = `Error: Stopped after 412 ${counted}`;
      assert.equal(key(cause), key(cause.replace("412", "498")), counted);
    }
  });

  it("takes the place as it is", () => {
    assert.notEqual(key(one, "route /api/v1/a"), key(one, "route /api/v2/a"));
  });

  it("is the same for a long message that was cut in another spot", () => {
    const long = (tries: number) => cleanCause(new Error(`${contact("1f0c9a3e-5b7d-4c21-9e8f-0a1b2c3d4e5f", tries)} ${"and so on, ".repeat(80)}`));
    assert.equal(key(long(9)), key(long(10)));
  });
});
