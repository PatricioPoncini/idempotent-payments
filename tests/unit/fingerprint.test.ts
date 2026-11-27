import { describe, expect, it } from "vitest";
import { canonicalJson, fingerprint } from "../../src/idempotency/fingerprint.js";

describe("fingerprint", () => {
  it("ignores key order, at any depth", () => {
    expect(canonicalJson({ b: 1, a: { d: [1, { z: 1, y: 2 }], c: null } })).toBe(
      '{"a":{"c":null,"d":[1,{"y":2,"z":1}]},"b":1}',
    );
    expect(fingerprint("POST", "/payments", '{"a":1,"b":2}')).toBe(fingerprint("post", "/payments", '{ "b": 2, "a": 1 }'));
  });

  it("changes with the body, the path and the method", () => {
    const base = fingerprint("POST", "/payments", '{"amountCents":100}');
    expect(fingerprint("POST", "/payments", '{"amountCents":101}')).not.toBe(base);
    expect(fingerprint("POST", "/payments/1/refund", '{"amountCents":100}')).not.toBe(base);
    expect(fingerprint("PUT", "/payments", '{"amountCents":100}')).not.toBe(base);
  });

  it("treats a non-JSON body as raw text", () => {
    expect(fingerprint("POST", "/x", "not json")).toBe(fingerprint("POST", "/x", "not json"));
    expect(fingerprint("POST", "/x", "not json")).not.toBe(fingerprint("POST", "/x", "not  json"));
  });
});
