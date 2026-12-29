"use client";

import Link from "next/link";
import { useState } from "react";
import { filterProducts, pageCount, paginate, sortProducts, type SortKey } from "@/lib/catalog";
import { formatPrice } from "@/lib/format";
import type { Category, Product } from "@/lib/types";

export function Catalog({ products }: { products: Product[] }) {
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState<Category | "all">("all");
  const [sort, setSort] = useState<SortKey>("featured");
  const [page, setPage] = useState(1);

  const matches = sortProducts(filterProducts(products, query, category), sort);
  const pages = pageCount(matches.length);
  const visible = paginate(matches, page);

  return (
    <>
      <div className="filters">
        <label>
          Search
          <input
            type="search"
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
              setPage(1);
            }}
          />
        </label>
        <label>
          Category
          <select
            value={category}
            onChange={(event) => {
              setCategory(event.target.value as Category | "all");
              setPage(1);
            }}
          >
            <option value="all">All</option>
            <option value="desk">Desk</option>
            <option value="bags">Bags</option>
            <option value="drinkware">Drinkware</option>
            <option value="stationery">Stationery</option>
          </select>
        </label>
        <label>
          Sort by
          <select
            value={sort}
            onChange={(event) => {
              setSort(event.target.value as SortKey);
              setPage(1);
            }}
          >
            <option value="featured">Featured</option>
            <option value="price-asc">Price: low to high</option>
            <option value="price-desc">Price: high to low</option>
            <option value="name">Name</option>
          </select>
        </label>
      </div>

      <p data-testid="result-count">
        {matches.length} {matches.length === 1 ? "product" : "products"}
      </p>

      <ul className="grid">
        {visible.map((product) => (
          <li key={product.id} data-testid="product-card">
            <Link href={`/products/${product.slug}`}>
              <img src={product.image} alt="" />
              <h2>{product.name}</h2>
            </Link>
            <p data-testid="price">{formatPrice(product.priceCents)}</p>
          </li>
        ))}
      </ul>

      <nav className="pagination" aria-label="Pagination">
        <button type="button" disabled={page <= 1} onClick={() => setPage(page - 1)}>
          Previous
        </button>
        <span>
          Page {page} of {pages}
        </span>
        <button type="button" disabled={page >= pages} onClick={() => setPage(page + 1)}>
          Next
        </button>
      </nav>
    </>
  );
}
