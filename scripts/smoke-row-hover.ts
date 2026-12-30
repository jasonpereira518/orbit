/**
 * Opening a person in chat's list by resting on them (`src/lib/row-hover.ts`): a brush past
 * opens nobody, and a row with a draft or menu open is never swapped away.
 *
 * Pure. Run: npx tsx scripts/smoke-row-hover.ts
 */
import { createRowHover } from "../src/lib/row-hover";

let failures = 0;
function check(label: string, ok: boolean, detail?: unknown) {
  if (ok) console.log(`  ok   ${label}`);
  else {
    failures++;
    console.error(`  FAIL ${label}${detail === undefined ? "" : `\n       ${JSON.stringify(detail)}`}`);
  }
}
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function main() {
  let busy = false;
  let opened: string[] = [];
  const hover = createRowHover({ isBusy: () => busy, open: (k) => opened.push(k), delay: 40 });

  hover.over("a");
  hover.cancel();
  await wait(80);
  check("leaving before the wait ends opens nobody", opened.length === 0, opened);

  hover.over("a");
  hover.over("b");
  hover.over("c");
  await wait(80);
  check("brushing past several opens only the one rested on", opened.join() === "c", opened);

  opened = [];
  hover.over("a");
  await wait(25);
  hover.over("a");
  await wait(30);
  check("moving within a row does not restart the wait", opened.join() === "a", opened);

  opened = [];
  busy = true;
  hover.over("b");
  await wait(80);
  check("a busy row stays open", opened.length === 0, opened);

  hover.over("b");
  busy = false;
  await wait(80);
  check("busy is asked when the wait ends, and the same row can be tried again", opened.join() === "b", opened);

  if (failures) process.exit(1);
  console.log("\nrow hover: all checks passed");
}
void main();
