import { expect, test } from "bun:test";
import type { Row } from "@confire/ui/types.ts";
import { copyToQuoteBlock } from "./copyToQuote.ts";

const row = (o: Row = {}): Row => ({ id: crypto.randomUUID(), quotable: true, docEntry: null, picked: "yes", cardCode: "C1", ...o });

test("enabled for picked, quotable configurations of one customer", () => {
  expect(copyToQuoteBlock([row()])).toBeNull();
  expect(copyToQuoteBlock([row(), row()])).toBeNull();
});

test("each rule, the first failing one named", () => {
  expect(copyToQuoteBlock([])).toBe("CONFIG_COPY_SELECT");
  expect(copyToQuoteBlock([row({ quotable: false })])).toBe("CONFIG_COPY_DRAFT_ONLY");
  expect(copyToQuoteBlock([row({ docEntry: 5 })])).toBe("CONFIG_COPY_DRAFT_ONLY"); // reopened: it re-quotes from its page
  expect(copyToQuoteBlock([row({ picked: "no" })])).toBe("CONFIG_COPY_PICK_FIRST");
  expect(copyToQuoteBlock([row(), row({ cardCode: "C2" })])).toBe("CONFIG_COPY_ONE_CUSTOMER");
  expect(copyToQuoteBlock([row({ cardCode: null })])).toBe("CONFIG_COPY_ONE_CUSTOMER");
  expect(copyToQuoteBlock(Array.from({ length: 21 }, () => row()))).toBe("CONFIG_COPY_MAX");
  expect(copyToQuoteBlock([row({ quotable: false }), row({ picked: "no" })])).toBe("CONFIG_COPY_DRAFT_ONLY");
});
