import { describe, expect, it } from "vitest";
import { REVIEW_LINK_VALID_DAYS } from "@/data/reviews";
import { averageRating, isReviewLinkValid, suggestedDisplayName } from "./utils";

const DAY = 24 * 60 * 60 * 1000;

describe("suggestedDisplayName", () => {
  it("is the first name and the initial of the last name", () => {
    expect(suggestedDisplayName("Lotte", "Vermeulen")).toBe("Lotte V.");
  });

  it("capitalises the initial and trims both names", () => {
    expect(suggestedDisplayName("  Lotte ", "  van den Berg")).toBe("Lotte V.");
  });

  it("is only the first name without a last name", () => {
    expect(suggestedDisplayName("Lotte", "")).toBe("Lotte");
    expect(suggestedDisplayName("Lotte", "   ")).toBe("Lotte");
    expect(suggestedDisplayName("Lotte", null)).toBe("Lotte");
    expect(suggestedDisplayName("Lotte", undefined)).toBe("Lotte");
  });

  it("keeps accents and other alphabets", () => {
    expect(suggestedDisplayName("Zoë", "Émile")).toBe("Zoë É.");
  });
});

describe("averageRating", () => {
  it("is null without ratings", () => {
    expect(averageRating([])).toBeNull();
  });

  it("is the rating itself for one", () => {
    expect(averageRating([4])).toBe(4);
  });

  it("rounds to one decimal", () => {
    expect(averageRating([5, 4, 4])).toBe(4.3);
    expect(averageRating([5, 5, 4])).toBe(4.7);
    expect(averageRating([1, 2])).toBe(1.5);
  });

  it("stays between 1 and 5", () => {
    expect(averageRating([1, 1, 1])).toBe(1);
    expect(averageRating([5, 5, 5, 5])).toBe(5);
  });
});

describe("isReviewLinkValid", () => {
  const now = new Date("2026-12-01T12:00:00Z");

  it("is false when no mail was sent", () => {
    expect(isReviewLinkValid(null, now)).toBe(false);
  });

  it("works right after the mail", () => {
    expect(isReviewLinkValid(now, now)).toBe(true);
  });

  it("works up to and including the last day", () => {
    expect(isReviewLinkValid(new Date(now.getTime() - REVIEW_LINK_VALID_DAYS * DAY), now)).toBe(true);
  });

  it("stops one moment after", () => {
    expect(isReviewLinkValid(new Date(now.getTime() - REVIEW_LINK_VALID_DAYS * DAY - 1), now)).toBe(false);
  });

  it("uses the current time by default", () => {
    expect(isReviewLinkValid(new Date())).toBe(true);
  });
});
