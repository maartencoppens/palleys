import type { ReviewStatus } from "./types";

/*
 * The single source of truth for what can happen to a review. New ones wait for the team; a published one can still be
 * taken down for a reason from the review policy, and a refusal can be corrected.
 */
const TRANSITIONS: Record<ReviewStatus, ReviewStatus[]> = {
  PENDING: ["PUBLISHED", "REJECTED"],
  PUBLISHED: ["REJECTED"],
  REJECTED: ["PUBLISHED"],
};

export function canTransitionReview(from: ReviewStatus, to: ReviewStatus) {
  return TRANSITIONS[from].includes(to);
}

export const REVIEW_STATUS_LABELS: Record<ReviewStatus, string> = {
  PENDING: "Te modereren",
  PUBLISHED: "Gepubliceerd",
  REJECTED: "Geweigerd",
};
