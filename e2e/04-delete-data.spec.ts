import { expect, test } from "@playwright/test";
import { createContact, ensureOnboarded, fillUntilEnabled, untilHydrated } from "./helpers";

const RECORD_COUNT = /^\d[\d,]* records?$/;

// Runs against the throwaway PGlite that playwright.config.ts creates, never a real account.
test("Settings → Delete data empties the account", async ({ page }) => {
  await ensureOnboarded(page);
  await createContact(page, "Katherine Johnson");

  await page.goto("/settings");
  const plan = page.getByText(/Demo account — plan limits lifted on localhost\. \d+ in your orbit\./);
  await expect(plan).toBeVisible();
  await expect(plan).not.toHaveText("Demo account — plan limits lifted on localhost. 0 in your orbit.");

  const dialog = page.getByRole("dialog", { name: "Delete your Orbit data" });
  await untilHydrated(
    () => page.getByRole("button", { name: "Delete data…" }).click(),
    () => expect(dialog).toBeVisible({ timeout: 5_000 })
  );
  await expect(dialog.getByText(RECORD_COUNT).first()).toBeVisible();

  // Opens with nothing chosen: no box ticked, and nothing to press even with the word typed.
  await expect(dialog.getByText(/^0 of \d+ selected$/)).toBeVisible();
  await expect(dialog.getByRole("checkbox", { checked: true })).toHaveCount(0);
  const nothingChosen = dialog.getByRole("button", { name: "Delete selected" });
  await dialog.getByPlaceholder("delete").fill("delete");
  await expect(nothingChosen).toBeDisabled();
  // The label counts what will go.
  await dialog.getByRole("checkbox", { name: "Chat history" }).click();
  await expect(dialog.getByRole("button", { name: "Delete 1 category" })).toBeEnabled();
  // Cancel forgets the tick and the typed word, so the dialog never reopens armed.
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(dialog).toBeHidden();
  await page.getByRole("button", { name: "Delete data…" }).click();
  await expect(dialog.getByText(/^0 of \d+ selected$/)).toBeVisible();
  await expect(dialog.getByPlaceholder("delete")).toHaveValue("");

  await dialog.getByRole("button", { name: "Select all" }).click();
  const confirm = dialog.getByRole("button", { name: "Delete everything" });
  await fillUntilEnabled(dialog.getByPlaceholder("delete"), "delete", confirm);
  await confirm.click();
  await expect(page.getByText("All data deleted")).toBeVisible({ timeout: 60_000 });

  await page.reload();
  await expect(page.getByText("Demo account — plan limits lifted on localhost. 0 in your orbit.")).toBeVisible();
  await untilHydrated(
    () => page.getByRole("button", { name: "Delete data…" }).click(),
    () => expect(dialog).toBeVisible({ timeout: 5_000 })
  );
  await expect(dialog.getByText(RECORD_COUNT)).toHaveCount(0);
});
