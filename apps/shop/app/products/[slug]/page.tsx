import { notFound } from "next/navigation";
import { AddToCart } from "@/components/add-to-cart";
import { formatPrice } from "@/lib/format";
import { products } from "@/lib/products";

export default async function ProductPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const product = products.find((item) => item.slug === slug);
  if (!product) notFound();

  const { width, height, depth } = product.dimensions!;

  return (
    <article className="product">
      <img src={product.image} alt={product.name} />
      <div>
        <h1>{product.name}</h1>
        <p data-testid="price">{formatPrice(product.priceCents)}</p>
        <p>{product.description}</p>
        <p data-testid="dimensions">
          {width} × {height} × {depth} cm
        </p>
        <AddToCart productId={product.id} />
      </div>
    </article>
  );
}
