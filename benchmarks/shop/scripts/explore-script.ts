import { refOf, type Call, type Turn } from "@sentinel/explorer/testing";

/**
 * Reports every silent bug, plus one claim that is false, without using a real model.
 *
 * This checks that the explorer's tools can show each bug and that the scorer judges them
 * correctly. It knows the answers in advance, so it says nothing about how many bugs a
 * real model finds.
 */

const startOver: Turn = () => [["start_over", {}]];
const open =
  (path: string): Turn =>
  () => [["open_page", { path }]];
const click =
  (item: string, double = false): Turn =>
  (page) => [["click", { ref: refOf(page, item), double }]];
const fill =
  (values: Record<string, string>): Turn =>
  (page) =>
    Object.entries(values).map(([label, value]): Call => {
      const ref = refOf(page, `input "${label}"`);
      return ["fill", { ref, value }];
    });
interface Claim {
  title: string;
  expected: string;
  evidence: string[];
  absent?: string[];
  quote?: string;
}
const report =
  ({ title, expected, evidence, absent = [], quote = "" }: Claim): Turn =>
  () => [
    [
      "report_bug",
      { title, expected, actual: title, basis: "Any shop works this way", quote, evidence, absent },
    ],
  ];
const buy = (slug: string): Turn[] => [open(`/products/${slug}`), click('button "Add to cart"')];

/** What the script reports for each bug. The diagnosis benchmark starts from these findings. */
export const CLAIMS: Record<string, Claim> = {
  "SHOP-003": {
    title: "The last products can't be reached",
    expected: "Paging leads to all 13 products",
    evidence: ["13 products", 'button "Next" (disabled)'],
  },
  "SHOP-004": {
    title: "Prices are out of order when sorted from low to high",
    expected: "The cheapest product comes first",
    evidence: ["$118.00", "$12.00"],
  },
  "SHOP-005": {
    title: "An order of exactly $50 pays for shipping",
    expected: "Shipping is free",
    evidence: ["Subtotal $50.00", "Shipping $5.99"],
    quote: "Free shipping on orders of $50 or more.",
  },
  "SHOP-006": {
    title: "A coupon makes the total negative",
    expected: "A discount is never larger than the subtotal",
    evidence: ["Subtotal $8.00", "Total -$6.01"],
  },
  "SHOP-008": {
    title: "Removing the Canvas Tote removes the Travel Mug instead",
    expected: "The Canvas Tote is removed and the Travel Mug stays",
    evidence: ['button "Remove Canvas Tote"'],
    absent: ["Remove Travel Mug"],
  },
  "SHOP-009": {
    title: "Double-clicking Place order places two orders",
    expected: "One order is placed",
    evidence: ["POST /api/orders returned 201", "POST /api/orders returned 201"],
  },
};

const STEPS: Record<keyof typeof CLAIMS, Turn[]> = {
  "SHOP-003": [click('button "Next"')],
  "SHOP-004": [
    (page) => [["choose", { ref: refOf(page, 'select "Sort by"'), option: "Price: low to high" }]],
  ],
  "SHOP-005": [...buy("desk-mat"), open("/cart")],
  "SHOP-006": [...buy("sticker-pack"), open("/checkout"), fill({ "Coupon code": "TAKE20" })],
  "SHOP-008": [
    ...buy("travel-mug"),
    ...buy("canvas-tote"),
    open("/cart"),
    click('button "Remove Canvas Tote"'),
  ],
  "SHOP-009": [
    ...buy("canvas-tote"),
    open("/checkout"),
    fill({ Name: "Ada", Email: "ada@example.com", Address: "1 Main St" }),
    click('button "Place order"', true),
  ],
};

export const REAL_CLAIMS: Turn[] = Object.keys(CLAIMS).flatMap((id) => [
  startOver,
  ...STEPS[id],
  report(CLAIMS[id]),
]);

export const SCRIPT: Turn[] = [
  ...REAL_CLAIMS,
  // Not a bug.
  startOver,
  report({
    title: "The shop has no reviews",
    expected: "Products have reviews",
    evidence: ["Goods for getting things done"],
  }),
];
