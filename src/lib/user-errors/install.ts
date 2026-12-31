import { after } from "next/server";
import { setErrorSaver } from "@/lib/user-errors/hook";

/**
 * Called once, when the server starts (`src/instrumentation.ts`). From then on `reportError` has
 * somewhere to save to: after the answer has gone out, so that nobody waits for it.
 */
export function installErrorSaver(): void {
  setErrorSaver((e) => {
    const save = () =>
      import("@/lib/user-errors/save").then(
        ({ saveUserError }) => saveUserError(e),
        () => {}
      );
    try {
      after(save);
    } catch {
      // Outside a request there is no answer to come after.
      void save();
    }
  });
}
