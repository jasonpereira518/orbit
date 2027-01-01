import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { describe, it } from "node:test";
import { linesFor, whoAndHowOften } from "@/components/admin/error-details";
import { thrownText } from "@/lib/errors";

describe("who had an error, and how often", () => {
  for (const [people, yours, times, says] of [
    [1, 1, 1, "Only you, once"],
    [1, 2, 2, "Only you, twice in 30 days"],
    [1, 3, 3, "Only you, 3 times in 30 days"],
    [1, 0, 1, "1 other person, once"],
    [1, 0, 2, "1 other person, twice in 30 days"],
    [3, 0, 12, "3 other people, 12 times in 30 days"],
    [2, 1, 2, "You and 1 other person, twice in 30 days"],
    [4, 2, 12, "You and 3 other people, 12 times in 30 days"],
    // Some of them were nobody's: the server didn't know who had them.
    [1, 1, 5, "You and maybe others, 5 times in 30 days"],
    [0, 0, 1, "Not known who, once"],
    [0, 0, 5, "Not known who, 5 times in 30 days"],
  ] as const) {
    it(says, () => assert.equal(whoAndHowOften({ people, yours, times }), says));
  }
});

describe("what the browser says, when there is nothing else", () => {
  const says = (thrown: string | null) => linesFor("no record", thrown);

  it("is the error in its own words", () => {
    assert.deepEqual(says("TypeError: x is undefined"), ["No record of this one. The browser says: TypeError: x is undefined"]);
    assert.deepEqual(says(null), ["No record of this one"]);
    assert.deepEqual(linesFor("no answer", "TypeError: x is undefined"), ["Couldn’t load the details. The browser says: TypeError: x is undefined"]);
  });

  /** What the Next that is installed gives the browser of a production build for an error on the server. */
  async function standIn(): Promise<unknown> {
    const client = createRequire(__filename)(
      "next/dist/compiled/react-server-dom-turbopack/cjs/react-server-dom-turbopack-client.browser.production.js"
    ) as { createFromReadableStream(stream: ReadableStream, options: object): PromiseLike<unknown> };
    const answer = new Response('0:E{"digest":"517068523"}\n').body!;
    return Promise.resolve(client.createFromReadableStream(answer, {})).then(
      () => assert.fail("it answered with an error"),
      (err) => err
    );
  }

  it("is left out when it is what Next gives in place of any error on the server", async () => {
    const err = await standIn();
    assert.equal((err as { digest?: string }).digest, "517068523");
    assert.deepEqual(says(thrownText(err)), ["No record of this one"], `not recognized: ${thrownText(err)}`);
  });

  for (const line of [
    // As it is outside a production build of the browser, whole, cut short and reworded.
    "An error occurred in the Server Components render. The specific message is omitted in production builds to avoid leaking sensitive details. A digest property is included on this error instance which may provide additional details about the nature of the error.",
    "An error occurred in the Server Components render.",
    "Something went wrong on the server. Its message was omitted in production.",
    "An error occurred on the server. A digest property is included on this error.",
  ]) {
    it(`also: ${line.slice(0, 60)}`, () => {
      assert.deepEqual(says(thrownText(new Error(line))), ["No record of this one"]);
      assert.deepEqual(linesFor("no answer", thrownText(new Error(line))), ["Couldn’t load the details"]);
    });
  }

  it("is kept for React’s other numbered errors, which do say something", () => {
    const other = "Error: Minified React error #4410; visit https://react.dev/errors/4410 for the full message";
    assert.deepEqual(says(other), [`No record of this one. The browser says: ${other}`]);
    assert.deepEqual(says("Error: No row #441"), ["No record of this one. The browser says: Error: No row #441"]);
  });
});
