import { expect, test } from "@playwright/test";
import { fillCheckout, openWithCart } from "./helpers";

// Healthy flows. These pass with and without the planted bugs, which shows that
// a failing bug spec is caused by its bug and not by a broken shop or test setup.

test("CONTROL browse, add to cart and see the total", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("link", { name: "Canvas Tote" }).click();
  await page.getByRole("button", { name: "Add to cart" }).click();
  await expect(page.getByTestId("cart-count")).toHaveText("1");
  await page.getByRole("link", { name: /^Cart/ }).click();
  await expect(page.getByTestId("total")).toHaveText("$29.99");
});

test("CONTROL place an order", async ({ page }) => {
  await openWithCart(page, "/checkout", ["p01"]);
  await fillCheckout(page);
  await page.getByRole("button", { name: "Place order" }).click();
  await expect(page.getByRole("heading", { name: "Thanks, Ada Lovelace" })).toBeVisible();
  await expect(page.getByTestId("total")).toHaveText("$64.00");
});

test("CONTROL subscribe to the newsletter", async ({ page }) => {
  await page.goto("/");
  await page.getByLabel("Newsletter").fill("ada@example.com");
  await page.getByRole("button", { name: "Subscribe" }).click();
  await expect(page.getByText("Thanks, you're on the list.")).toBeVisible();
});
