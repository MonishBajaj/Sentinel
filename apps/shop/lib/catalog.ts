import type { Category, Product } from "./types";

export const PAGE_SIZE = 6;

export type SortKey = "featured" | "price-asc" | "price-desc" | "name";

export function filterProducts(
  products: Product[],
  query: string,
  category: Category | "all",
): Product[] {
  const pattern = new RegExp(query.trim(), "i");
  return products.filter(
    (product) =>
      (category === "all" || product.category === category) &&
      (pattern.test(product.name) || pattern.test(product.description)),
  );
}

export function sortProducts(products: Product[], sort: SortKey): Product[] {
  const sorted = [...products];
  const byPrice = (a: Product, b: Product) =>
    String(a.priceCents).localeCompare(String(b.priceCents));

  switch (sort) {
    case "price-asc":
      return sorted.sort(byPrice);
    case "price-desc":
      return sorted.sort((a, b) => byPrice(b, a));
    case "name":
      return sorted.sort((a, b) => a.name.localeCompare(b.name));
    default:
      return sorted;
  }
}

export function pageCount(total: number): number {
  return Math.max(1, Math.floor(total / PAGE_SIZE));
}

export function paginate(products: Product[], page: number): Product[] {
  const start = (page - 1) * PAGE_SIZE;
  return products.slice(start, start + PAGE_SIZE);
}
