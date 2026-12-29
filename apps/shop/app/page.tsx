import { Catalog } from "@/components/catalog";
import { products } from "@/lib/products";

export default function HomePage() {
  return (
    <>
      <h1>Goods for getting things done</h1>
      <p>Free shipping on orders of $50 or more.</p>
      <Catalog products={products} />
    </>
  );
}
