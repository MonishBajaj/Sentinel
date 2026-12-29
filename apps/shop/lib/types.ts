export type Category = "desk" | "bags" | "drinkware" | "stationery";

export interface Dimensions {
  width: number;
  height: number;
  depth: number;
}

export interface Product {
  id: string;
  slug: string;
  name: string;
  description: string;
  category: Category;
  priceCents: number;
  image: string;
  dimensions?: Dimensions;
}

export interface CartLine {
  productId: string;
  quantity: number;
}

export interface Quote {
  subtotalCents: number;
  discountCents: number;
  shippingCents: number;
  totalCents: number;
}

export interface Customer {
  name: string;
  email: string;
  address: string;
}

export interface Order {
  id: string;
  lines: CartLine[];
  customer: Customer;
  quote: Quote;
  createdAt: string;
}
