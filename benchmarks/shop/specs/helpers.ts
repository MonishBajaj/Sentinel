import { expect, type Page } from "@playwright/test";

/** Seeds the cart, then opens a page that reads it. */
export async function openWithCart(page: Page, path: string, productIds: string[]) {
  const lines = productIds.map((productId) => ({ productId, quantity: 1 }));
  await page.addInitScript((cart) => {
    if (!localStorage.getItem("shop-cart")) localStorage.setItem("shop-cart", cart);
  }, JSON.stringify(lines));
  await page.goto(path);
  await expect(page.getByTestId("cart-count")).toHaveText(String(productIds.length));
}

export async function fillCheckout(page: Page) {
  await page.getByLabel("Name").fill("Ada Lovelace");
  await page.getByLabel("Email", { exact: true }).fill("ada@example.com");
  await page.getByLabel("Address").fill("1 Main Street");
}
