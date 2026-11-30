import { describe, expect, it } from "vitest";
import { canTransitionReview, REVIEW_STATUS_LABELS } from "./status";
import type { ReviewStatus } from "./types";

const STATUSES: ReviewStatus[] = ["PENDING", "PUBLISHED", "REJECTED"];

// Every pair, so a new transition is a deliberate change to this table.
const ALLOWED: Record<ReviewStatus, ReviewStatus[]> = {
  PENDING: ["PUBLISHED", "REJECTED"],
  PUBLISHED: ["REJECTED"],
  REJECTED: ["PUBLISHED"],
};

describe("review status machine", () => {
  for (const from of STATUSES) {
    for (const to of STATUSES) {
      const allowed = ALLOWED[from].includes(to);
      it(`${from} → ${to} is ${allowed ? "allowed" : "refused"}`, () => {
        expect(canTransitionReview(from, to)).toBe(allowed);
      });
    }
  }

  it("never goes back to waiting for moderation", () => {
    expect(STATUSES.some((from) => canTransitionReview(from, "PENDING"))).toBe(false);
  });

  it("has a Dutch label for every status", () => {
    for (const status of STATUSES) expect(REVIEW_STATUS_LABELS[status]).toMatch(/\S/);
  });
});
