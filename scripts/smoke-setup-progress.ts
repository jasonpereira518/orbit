/** The setup checklist's finish plays once per device: showing items never undoes "done". */
import { progressWhenShown } from "../src/components/dashboard/setup-progress";

let failures = 0;
const check = (label: string, ok: boolean) => {
  if (ok) console.log(`  ok    ${label}`);
  else {
    failures++;
    console.error(`  FAIL  ${label}`);
  }
};

check("a fresh device records open", progressWhenShown(null) === "open");
check("an open device stays open", progressWhenShown("open") === "open");
check("items coming back after the finish keep done", progressWhenShown("done") === "done");
check("an unknown stored value records open", progressWhenShown("garbage") === "open");

if (failures) process.exit(1);
console.log("smoke-setup-progress: all checks passed");
process.exit(0);
