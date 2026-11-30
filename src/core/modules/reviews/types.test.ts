import { describe, expect, it } from "vitest";
import { REVIEW_LIMITS, REVIEW_REJECT_REASON_KEYS } from "@/data/reviews";
import { reviewFormRequestSchema, reviewLookupSchema, reviewModerationSchema, reviewSubmitSchema } from "./types";

const TOKEN = "a".repeat(43);

describe("reviewLookupSchema", () => {
  it("normalises the order number and the e-mail address", () => {
    expect(reviewLookupSchema.parse({ orderNumber: " ply 1042 ", email: "  Lotte@Example.BE " })).toEqual({
      orderNumber: "PLY1042",
      email: "lotte@example.be",
    });
  });

  it("keeps the language when given", () => {
    expect(reviewLookupSchema.parse({ orderNumber: "PLY1042", email: "a@b.be", locale: "en" }).locale).toBe("en");
  });

  it("refuses something that isn't an order number", () => {
    expect(reviewLookupSchema.safeParse({ orderNumber: "hallo", email: "a@b.be" }).success).toBe(false);
    expect(reviewLookupSchema.safeParse({ orderNumber: "", email: "a@b.be" }).success).toBe(false);
    expect(reviewLookupSchema.safeParse({ orderNumber: "X".repeat(41), email: "a@b.be" }).success).toBe(false);
  });

  it("refuses an invalid e-mail address", () => {
    expect(reviewLookupSchema.safeParse({ orderNumber: "PLY1042", email: "geen-mail" }).success).toBe(false);
    expect(reviewLookupSchema.safeParse({ orderNumber: "PLY1042" }).success).toBe(false);
  });

  it("refuses a made-up language code that is too long", () => {
    expect(reviewLookupSchema.safeParse({ orderNumber: "PLY1042", email: "a@b.be", locale: "nederlands" }).success).toBe(false);
  });
});

describe("reviewFormRequestSchema", () => {
  it("takes a token of a sensible length", () => {
    expect(reviewFormRequestSchema.parse({ token: TOKEN }).token).toBe(TOKEN);
  });

  it("refuses tokens that are too short or too long", () => {
    expect(reviewFormRequestSchema.safeParse({ token: "kort" }).success).toBe(false);
    expect(reviewFormRequestSchema.safeParse({ token: "a".repeat(129) }).success).toBe(false);
    expect(reviewFormRequestSchema.safeParse({}).success).toBe(false);
  });
});

describe("reviewSubmitSchema", () => {
  const valid = { token: TOKEN, rating: 5, body: "Prachtig gemaakt, lijkt echt op onze Milo!", displayName: "Lotte V." };

  it("accepts a normal review and trims the texts", () => {
    expect(reviewSubmitSchema.parse({ ...valid, body: `  ${valid.body}  `, displayName: " Lotte V. " })).toEqual(valid);
  });

  it("only takes whole ratings from 1 to 5", () => {
    for (const rating of [1, 2, 3, 4, 5]) expect(reviewSubmitSchema.safeParse({ ...valid, rating }).success).toBe(true);
    for (const rating of [0, 6, -1, 4.5, Number.NaN]) expect(reviewSubmitSchema.safeParse({ ...valid, rating }).success).toBe(false);
    expect(reviewSubmitSchema.safeParse({ ...valid, rating: "5" }).success).toBe(false);
  });

  it("needs a text between the limits, counted after trimming", () => {
    const { min, max } = REVIEW_LIMITS.body;
    expect(reviewSubmitSchema.safeParse({ ...valid, body: "x".repeat(min) }).success).toBe(true);
    expect(reviewSubmitSchema.safeParse({ ...valid, body: "x".repeat(min - 1) }).success).toBe(false);
    expect(reviewSubmitSchema.safeParse({ ...valid, body: `   ${"x".repeat(min - 1)}   ` }).success).toBe(false);
    expect(reviewSubmitSchema.safeParse({ ...valid, body: "x".repeat(max) }).success).toBe(true);
    expect(reviewSubmitSchema.safeParse({ ...valid, body: "x".repeat(max + 1) }).success).toBe(false);
  });

  it("needs a name that isn't empty or too long", () => {
    expect(reviewSubmitSchema.safeParse({ ...valid, displayName: "   " }).success).toBe(false);
    expect(reviewSubmitSchema.safeParse({ ...valid, displayName: "x".repeat(REVIEW_LIMITS.displayName) }).success).toBe(true);
    expect(reviewSubmitSchema.safeParse({ ...valid, displayName: "x".repeat(REVIEW_LIMITS.displayName + 1) }).success).toBe(false);
  });

  it("needs the token", () => {
    expect(reviewSubmitSchema.safeParse({ ...valid, token: undefined }).success).toBe(false);
  });
});

describe("reviewModerationSchema", () => {
  it("publishes without anything else", () => {
    expect(reviewModerationSchema.parse({ action: "publish" })).toEqual({ action: "publish" });
  });

  it("refuses only with a reason from the review policy", () => {
    for (const reason of REVIEW_REJECT_REASON_KEYS) {
      expect(reviewModerationSchema.parse({ action: "reject", reason })).toEqual({ action: "reject", reason });
    }
    expect(reviewModerationSchema.safeParse({ action: "reject" }).success).toBe(false);
    expect(reviewModerationSchema.safeParse({ action: "reject", reason: "negatief" }).success).toBe(false);
  });

  it("trims a reply, allows an empty one (removing it) and caps its length", () => {
    expect(reviewModerationSchema.parse({ action: "reply", reply: "  Dank je!  " })).toEqual({ action: "reply", reply: "Dank je!" });
    expect(reviewModerationSchema.parse({ action: "reply", reply: "   " })).toEqual({ action: "reply", reply: "" });
    expect(reviewModerationSchema.safeParse({ action: "reply", reply: "x".repeat(REVIEW_LIMITS.reply + 1) }).success).toBe(false);
  });

  it("refuses unknown actions", () => {
    expect(reviewModerationSchema.safeParse({ action: "delete" }).success).toBe(false);
    expect(reviewModerationSchema.safeParse({}).success).toBe(false);
  });
});
