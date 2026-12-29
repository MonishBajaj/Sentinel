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
const report =
  (title: string, evidence: string[], quote = "", absent: string[] = []): Turn =>
  () => [
    [
      "report_bug",
      { title, expected: "As stated", actual: title, basis: "Scripted", quote, evidence, absent },
    ],
  ];
const buy = (slug: string): Turn[] => [open(`/products/${slug}`), click('button "Add to cart"')];

export const SCRIPT: Turn[] = [
  // SHOP-003
  startOver,
  click('button "Next"'),
  report("The last products can't be reached", ["13 products", 'button "Next" (disabled)']),
  // SHOP-004
  startOver,
  (page) => [["choose", { ref: refOf(page, 'select "Sort by"'), option: "Price: low to high" }]],
  report("Prices are out of order", ["$118.00", "$12.00"]),
  // SHOP-005
  startOver,
  ...buy("desk-mat"),
  open("/cart"),
  report(
    "A $50 order pays for shipping",
    ["Subtotal $50.00", "Shipping $5.99"],
    "Free shipping on orders of $50 or more.",
  ),
  // SHOP-006
  startOver,
  ...buy("sticker-pack"),
  open("/checkout"),
  fill({ "Coupon code": "TAKE20" }),
  report("The total is negative", ["Subtotal $8.00", "Total -$6.01"]),
  // SHOP-008
  startOver,
  ...buy("travel-mug"),
  ...buy("canvas-tote"),
  open("/cart"),
  click('button "Remove Canvas Tote"'),
  report("The wrong item is removed", ['button "Remove Canvas Tote"'], "", ["Remove Travel Mug"]),
  // SHOP-009
  startOver,
  ...buy("canvas-tote"),
  open("/checkout"),
  fill({ Name: "Ada", Email: "ada@example.com", Address: "1 Main St" }),
  click('button "Place order"', true),
  report("Two orders are placed", [
    "POST /api/orders returned 201",
    "POST /api/orders returned 201",
  ]),
  // Not a bug.
  startOver,
  report("The shop has no reviews", ["Goods for getting things done"]),
];
