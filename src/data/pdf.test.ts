import { describe, expect, it } from "vitest";
import { chunkText } from "./pdf";
describe("PDF chunks", () => {
  it("2500/250 overlap no invented text", () => {
    expect(chunkText("", 2500, 250)).toEqual([]);
    expect(chunkText("abc", 2500, 250)).toEqual(["abc"]);
    const chunks = chunkText("a".repeat(5000), 2500, 250);
    expect(chunks[0]).toHaveLength(2500);
    expect(chunks.length).toBeGreaterThan(1);
  });
});
