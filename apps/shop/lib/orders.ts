import { randomUUID } from "node:crypto";
import { products } from "./products";
import { quoteCart } from "./pricing";
import type { CartLine, Customer, Order } from "./types";

// Kept on globalThis so every route bundle shares one store. Orders reset on restart.
const store = globalThis as typeof globalThis & { shopOrders?: Map<string, Order> };
const orders = (store.shopOrders ??= new Map<string, Order>());

export interface OrderInput {
  lines: CartLine[];
  customer: Customer;
  coupon: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function parseLine(value: unknown): CartLine | null {
  if (!isRecord(value)) return null;
  const { productId, quantity } = value;
  if (typeof productId !== "string" || !products.some((item) => item.id === productId)) return null;
  if (!Number.isInteger(quantity) || Number(quantity) < 1 || Number(quantity) > 99) return null;
  return { productId, quantity: Number(quantity) };
}

export function parseOrderInput(body: unknown): OrderInput | null {
  if (!isRecord(body) || !Array.isArray(body.lines) || !isRecord(body.customer)) return null;

  const lines = body.lines.map(parseLine);
  if (lines.length === 0 || lines.some((line) => line === null)) return null;

  const { name, email, address } = body.customer;
  if (typeof name !== "string" || typeof email !== "string" || typeof address !== "string") {
    return null;
  }
  if (!name.trim() || !email.includes("@") || !address.trim()) return null;

  return {
    lines: lines as CartLine[],
    customer: { name: name.trim(), email: email.trim(), address: address.trim() },
    coupon: typeof body.coupon === "string" ? body.coupon : "",
  };
}

export function createOrder(input: OrderInput): Order {
  const order: Order = {
    id: randomUUID(),
    lines: input.lines,
    customer: input.customer,
    quote: quoteCart(input.lines, products, input.coupon),
    createdAt: new Date().toISOString(),
  };
  orders.set(order.id, order);
  return order;
}

export function getOrder(id: string): Order | undefined {
  return orders.get(id);
}
