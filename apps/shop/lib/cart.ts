import type { CartLine, Product } from "./types";

export interface CartRow extends CartLine {
  product: Product;
}

export function addLine(lines: CartLine[], productId: string): CartLine[] {
  const existing = lines.find((line) => line.productId === productId);
  if (!existing) return [...lines, { productId, quantity: 1 }];
  return setQuantity(lines, productId, existing.quantity + 1);
}

export function setQuantity(lines: CartLine[], productId: string, quantity: number): CartLine[] {
  const safe = Math.min(99, Math.max(1, Math.trunc(quantity) || 1));
  return lines.map((line) => (line.productId === productId ? { ...line, quantity: safe } : line));
}

export function removeLineAt(lines: CartLine[], index: number): CartLine[] {
  return lines.filter((_, position) => position !== index);
}

/** Cart rows joined with product details, in alphabetical order for display. */
export function toCartRows(lines: CartLine[], products: Product[]): CartRow[] {
  return lines
    .flatMap((line) => {
      const product = products.find((item) => item.id === line.productId);
      return product ? [{ ...line, product }] : [];
    })
    .sort((a, b) => a.product.name.localeCompare(b.product.name));
}
