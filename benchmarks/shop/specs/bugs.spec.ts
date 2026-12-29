import { expect, test } from "@playwright/test";
import { fillCheckout, openWithCart } from "./helpers";

// Each spec asserts the CORRECT behaviour, so it fails while its bug is present.
// The deciding assertion's message starts with the bug id. The verifier requires
// that id in the failure, so an unrelated error doesn't count as a reproduction.

test("SHOP-001", async ({ page }) => {
  const response = await page.goto("/products/gift-card");
  expect(response?.status(), "SHOP-001: product page responds with 200").toBe(200);
  await expect(page.getByRole("heading", { name: "Gift Card" })).toBeVisible();
});

test("SHOP-002", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto("/");
  await page.getByLabel("Search").fill("(");
  await expect(
    page.getByTestId("result-count"),
    "SHOP-002: searching for a bracket shows zero results",
  ).toHaveText("0 products");
  expect(errors).toEqual([]);
});

test("SHOP-003", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByTestId("result-count")).toHaveText("13 products");
  const cards = page.getByTestId("product-card");
  const next = page.getByRole("button", { name: "Next" });
  let seen = await cards.count();
  for (let current = 2; await next.isEnabled(); current += 1) {
    await next.click();
    await expect(page.getByText(`Page ${current} of`)).toBeVisible();
    seen += await cards.count();
  }
  expect(seen, "SHOP-003: every product is reachable by paging").toBe(13);
});

test("SHOP-004", async ({ page }) => {
  await page.goto("/");
  await page.getByLabel("Sort by").selectOption("price-asc");
  const prices = (await page.getByTestId("price").allTextContents()).map((text) =>
    Number(text.replace("$", "")),
  );
  expect(prices).toHaveLength(6);
  const ascending = [...prices].sort((a, b) => a - b);
  expect(prices, "SHOP-004: prices are in ascending order").toEqual(ascending);
});

test("SHOP-005", async ({ page }) => {
  await openWithCart(page, "/cart", ["p08"]);
  await expect(page.getByTestId("subtotal")).toHaveText("$50.00");
  await expect(
    page.getByTestId("shipping"),
    "SHOP-005: an order of exactly $50 ships free",
  ).toHaveText("Free");
});

test("SHOP-006", async ({ page }) => {
  await openWithCart(page, "/checkout", ["p02"]);
  await page.getByLabel("Coupon code").fill("TAKE20");
  await expect(page.getByTestId("subtotal")).toHaveText("$8.00");
  await expect(
    page.getByTestId("total"),
    "SHOP-006: a coupon can't discount more than the subtotal",
  ).toHaveText("$5.99");
});

test("SHOP-007", async ({ page }) => {
  await page.goto("/");
  const responsePromise = page.waitForResponse("**/api/newsletter");
  await page.getByRole("button", { name: "Subscribe" }).click();
  const response = await responsePromise;
  expect(response.status(), "SHOP-007: an empty email is a 400, not a server error").toBe(400);
  await expect(page.getByText("Enter a valid email address.")).toBeVisible();
});

test("SHOP-008", async ({ page }) => {
  await openWithCart(page, "/cart", ["p04", "p03"]);
  await page.getByRole("button", { name: "Remove Canvas Tote" }).click();
  const rows = page.getByTestId("cart-row");
  await expect(rows).toHaveCount(1);
  await expect(rows, "SHOP-008: the clicked item is the one removed").toContainText("Travel Mug");
});

test("SHOP-009", async ({ page }) => {
  let requests = 0;
  await page.route("**/api/orders", async (route) => {
    requests += 1;
    await new Promise((resolve) => setTimeout(resolve, 500));
    await route.continue();
  });
  await openWithCart(page, "/checkout", ["p01"]);
  await fillCheckout(page);
  await page.getByRole("button", { name: "Place order" }).dblclick();
  await expect(page.getByRole("heading", { name: /^Thanks/ })).toBeVisible();
  expect(requests, "SHOP-009: a double click places one order").toBe(1);
});

test("SHOP-010", async ({ page }) => {
  await page.goto("/products/travel-mug");
  const image = page.getByRole("img", { name: "Travel Mug" });
  await expect
    .poll(() => image.evaluate((node: HTMLImageElement) => node.naturalWidth), {
      message: "SHOP-010: the product image loads",
    })
    .toBeGreaterThan(0);
});
