import { refOf, startFakeClaude, type Turn } from "@sentinel/explorer/testing";

/** Reports the counter that adds two. On any other site it stops at once. */
const COUNTER: Turn[] = [
  (page) => [["click", { ref: refOf(page, 'button "Add"'), double: false }]],
  () => [
    [
      "report_bug",
      {
        title: "Add counts two at a time",
        expected: "The count goes up by 1",
        actual: "The count goes up by 2",
        basis: "One press should count once.",
        quote: "Each press adds 1.",
        evidence: ["Count: 2"],
        absent: [],
      },
    ],
  ],
  () => "I tested the counter.",
];

const isCounter = (text: string) => text.includes("Each press adds 1.");
await startFakeClaude(
  (request) => (isCounter(JSON.stringify(request.messages[0])) ? COUNTER : []),
  { port: Number(process.argv[2]) },
);
console.log("ready");
