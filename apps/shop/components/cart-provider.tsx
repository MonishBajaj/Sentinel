"use client";

import { createContext, useCallback, useContext, useMemo, useSyncExternalStore } from "react";
import { addLine, removeLineAt, setQuantity } from "@/lib/cart";
import type { CartLine } from "@/lib/types";

const STORAGE_KEY = "shop-cart";
const EMPTY: CartLine[] = [];

let cachedRaw: string | null = null;
let cachedLines: CartLine[] = EMPTY;
const listeners = new Set<() => void>();

function readCart(): CartLine[] {
  const raw = localStorage.getItem(STORAGE_KEY);
  if (raw === cachedRaw) return cachedLines;
  cachedRaw = raw;
  try {
    const parsed: unknown = raw ? JSON.parse(raw) : EMPTY;
    cachedLines = Array.isArray(parsed) ? parsed : EMPTY;
  } catch {
    cachedLines = EMPTY;
  }
  return cachedLines;
}

function writeCart(lines: CartLine[]) {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(lines));
  listeners.forEach((listener) => listener());
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  window.addEventListener("storage", listener);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", listener);
  };
}

interface CartContextValue {
  lines: CartLine[];
  add: (productId: string) => void;
  update: (productId: string, quantity: number) => void;
  removeAt: (index: number) => void;
  clear: () => void;
}

const CartContext = createContext<CartContextValue | null>(null);

export function CartProvider({ children }: { children: React.ReactNode }) {
  const lines = useSyncExternalStore(subscribe, readCart, () => EMPTY);
  const add = useCallback((id: string) => writeCart(addLine(readCart(), id)), []);
  const update = useCallback(
    (id: string, quantity: number) => writeCart(setQuantity(readCart(), id, quantity)),
    [],
  );
  const removeAt = useCallback((index: number) => writeCart(removeLineAt(readCart(), index)), []);
  const clear = useCallback(() => writeCart([]), []);

  const value = useMemo(
    () => ({ lines, add, update, removeAt, clear }),
    [lines, add, update, removeAt, clear],
  );
  return <CartContext value={value}>{children}</CartContext>;
}

export function useCart(): CartContextValue {
  const cart = useContext(CartContext);
  if (!cart) throw new Error("useCart must be used inside CartProvider");
  return cart;
}
