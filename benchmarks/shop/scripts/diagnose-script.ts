import type { FakeRequest, Turn } from "@sentinel/explorer/testing";

/**
 * Hands in the right diagnosis for every bug, without using a real model.
 *
 * This checks that the tools can express a test for each bug and that the scorer works.
 * It knows the answers in advance, so it says nothing about how well a real model does.
 */
interface Answer {
  file: string;
  code: string;
  shows: string[];
  controls?: { role: string; name: string; state: string }[];
  requests?: { method: string; path: string; times: number }[];
}

const ANSWERS: Record<string, Answer> = {
  "SHOP-001": {
    file: "app/products/[slug]/page.tsx",
    code: "const { width, height, depth } = product.dimensions!;",
    shows: ["Gift Card"],
  },
  "SHOP-002": {
    file: "lib/catalog.ts",
    code: 'const pattern = new RegExp(query.trim(), "i");',
    shows: ["0 products"],
  },
  "SHOP-003": {
    file: "lib/catalog.ts",
    code: "return Math.max(1, Math.floor(total / PAGE_SIZE));",
    shows: ["Page 2 of 3"],
    controls: [{ role: "button", name: "Next", state: "enabled" }],
  },
  "SHOP-004": {
    file: "lib/catalog.ts",
    code: "const byPrice = (a: Product, b: Product) =>\n  String(a.priceCents).localeCompare(String(b.priceCents));",
    shows: ["$8.00", "$12.00"],
  },
  "SHOP-005": {
    file: "lib/pricing.ts",
    code: "return subtotalCents > FREE_SHIPPING_THRESHOLD_CENTS ? 0 : SHIPPING_CENTS;",
    shows: ["Subtotal $50.00", "Shipping Free"],
  },
  "SHOP-006": {
    file: "lib/pricing.ts",
    code: "return coupon.cents;",
    shows: ["Subtotal $8.00", "Total $5.99"],
  },
  "SHOP-007": {
    file: "app/api/newsletter/route.ts",
    code: "const email = body.email.trim().toLowerCase();",
    shows: ["Enter a valid email address."],
  },
  "SHOP-008": {
    file: "app/cart/page.tsx",
    code: "onClick={() => removeAt(index)}",
    shows: ["Travel Mug"],
    controls: [{ role: "button", name: "Remove Canvas Tote", state: "absent" }],
  },
  "SHOP-009": {
    file: "app/checkout/page.tsx",
    code: "event.preventDefault();",
    shows: ["Thanks, Ada"],
    requests: [{ method: "POST", path: "/api/orders", times: 1 }],
  },
  "SHOP-010": {
    file: "lib/products.ts",
    code: 'image: "/products/travel_mug.svg",',
    shows: ["Travel Mug"],
  },
};

export function scriptFor(id: string): Turn[] {
  const { file, code, shows, controls = [], requests = [] } = ANSWERS[id];
  return [
    () => [["read_file", { file, from_line: 1 }]],
    () => [["try_test", { name: `${id} works`, shows, hides: [], controls, requests }]],
    () => [
      ["submit_diagnosis", { summary: "Scripted", explanation: "", causes: [{ file, code }] }],
    ],
  ];
}

export function firstMessage(request: FakeRequest): string {
  return String(request.messages[0].content);
}
