import { test, expect } from "@playwright/test";

test("frontend gives a clear recovery path when Clerk/backend configuration is unavailable", async ({ page }) => {
  const consoleErrors: string[] = [];
  page.on("pageerror", (error) => consoleErrors.push(error.message));
  await page.goto("/");
  await expect(
    page.getByRole("heading", { name: "MediCore sign-in is not configured" }),
  ).toBeVisible({ timeout: 55_000 });
  await expect(page.getByText(/Start the FastAPI backend on port 8001/)).toBeVisible();
  expect(consoleErrors).toEqual([]);
});
