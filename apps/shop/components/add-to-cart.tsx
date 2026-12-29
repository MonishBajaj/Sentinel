"use client";

import { useState } from "react";
import { useCart } from "./cart-provider";

export function AddToCart({ productId }: { productId: string }) {
  const { add } = useCart();
  const [added, setAdded] = useState(false);

  return (
    <>
      <button
        type="button"
        onClick={() => {
          add(productId);
          setAdded(true);
        }}
      >
        Add to cart
      </button>
      <p role="status">{added ? "Added to your cart." : ""}</p>
    </>
  );
}
