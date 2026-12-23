import { expect, test } from "@playwright/test";
/** Runs after acceptance.spec.ts, on the same database. */
test("an administrator imports a folder; unclear files are explained, not guessed", async ({ page: p }) => {
  await p.goto("/"); await p.getByLabel("Email").fill("admin@e2e.test"); await p.getByLabel("Password").fill("e2e-admin-password"); await p.getByRole("button", { name: "Sign in" }).click(); await expect(p.getByText("Hello,")).toBeVisible();
  await p.goto("/admin/imports"); await expect(p.getByText("It holds 3 files.")).toBeVisible(); await p.getByLabel("I have permission to use and share these files").first().check(); await p.getByRole("button", { name: "Import folder now" }).click();
  const log = p.getByRole("dialog", { name: "Import log" }); const item = (n: string) => log.getByRole("listitem").filter({ hasText: n });
  await expect(item("scan1.pdf")).toContainText("imported", { timeout: 40_000 }); await expect(item("scan1.pdf")).toContainText("Operating Systems"); await expect(item("file2.docx")).toContainText("titled as an assignment", { timeout: 40_000 });
  await expect(item("CSC2203_wrong_code.pdf")).toContainText("failed"); await expect(item("CSC2203_wrong_code.pdf")).toContainText("says Computer Networks, but"); await log.getByRole("button", { name: "Close" }).click(); await expect(p.getByRole("button", { name: "Stop watching" })).toBeVisible();
  await p.goto("/pyqs"); await expect(p.getByRole("link", { name: /Make-up 2022-23/ }).first()).toBeVisible({ timeout: 40_000 });
});
