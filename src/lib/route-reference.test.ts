import { describe, expect, it } from "vitest";

import { parseRouteReference, type ReferenceField } from "./route-reference";

const ID = "3f2504e0-4f89-41d3-9a0c-0305e82c3301";
const ID_FIELD: ReferenceField = { key: "id", kind: "uuid", label: "record ID" };
const NAME_FIELD: ReferenceField = { key: "name", kind: "text", label: "merchant name" };

describe("parseRouteReference", () => {
  it("accepts a well-formed UUID and ignores extra parameters", () => {
    expect(parseRouteReference(`?id=${ID}&utm=ignored`, [ID_FIELD])).toEqual({
      status: "ok",
      values: { id: ID },
    });
  });

  it("trims surrounding whitespace", () => {
    expect(parseRouteReference(`?id=%20${ID}%20`, [ID_FIELD])).toEqual({
      status: "ok",
      values: { id: ID },
    });
  });

  it("reports every missing field", () => {
    expect(parseRouteReference("", [ID_FIELD, NAME_FIELD])).toEqual({
      status: "missing",
      labels: ["record ID", "merchant name"],
    });
    expect(parseRouteReference("?id=", [ID_FIELD])).toEqual({
      status: "missing",
      labels: ["record ID"],
    });
  });

  it("rejects malformed UUIDs before any lookup", () => {
    for (const value of ["sample", "123", "not-a-uuid", "3f2504e0-4f89-11d3-9a0c-0305e82c3301"]) {
      expect(parseRouteReference(`?id=${value}`, [ID_FIELD])).toEqual({
        status: "invalid",
        label: "record ID",
      });
    }
  });

  it("allows URL-safe merchant names but rejects oversized text", () => {
    expect(parseRouteReference("?name=Blue%20Tokai", [NAME_FIELD])).toEqual({
      status: "ok",
      values: { name: "Blue Tokai" },
    });
    expect(parseRouteReference(`?name=${"a".repeat(201)}`, [NAME_FIELD])).toEqual({
      status: "invalid",
      label: "merchant name",
    });
  });

  it("validates a nested pair as a whole", () => {
    const fields: ReferenceField[] = [
      { key: "personId", kind: "uuid", label: "person ID" },
      { key: "entryId", kind: "uuid", label: "entry ID" },
    ];
    expect(parseRouteReference(`?personId=${ID}`, fields)).toEqual({
      status: "missing",
      labels: ["entry ID"],
    });
    expect(parseRouteReference(`?personId=${ID}&entryId=bad`, fields)).toEqual({
      status: "invalid",
      label: "entry ID",
    });
  });

  it("never echoes unrelated query values", () => {
    const result = parseRouteReference(`?id=${ID}&note=secret`, [ID_FIELD]);
    expect(result).toEqual({ status: "ok", values: { id: ID } });
  });
});
