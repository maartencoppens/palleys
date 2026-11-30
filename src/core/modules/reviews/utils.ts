import { REVIEW_LINK_VALID_DAYS } from "@/data/reviews";

/** "Lotte V.": first name and the initial of the last name, as a starting value the customer can change. */
export function suggestedDisplayName(firstName: string, lastName: string | null | undefined) {
  const initial = lastName?.trim().charAt(0);
  return initial ? `${firstName.trim()} ${initial.toUpperCase()}.` : firstName.trim();
}

/** The average of the ratings, to one decimal; null without any. */
export function averageRating(ratings: number[]) {
  if (ratings.length === 0) return null;
  return Math.round((ratings.reduce((sum, rating) => sum + rating, 0) / ratings.length) * 10) / 10;
}

/** The mail link works REVIEW_LINK_VALID_DAYS after the mail. */
export function isReviewLinkValid(requestedAt: Date | null, now = new Date()) {
  if (!requestedAt) return false;
  return now.getTime() - requestedAt.getTime() <= REVIEW_LINK_VALID_DAYS * 24 * 60 * 60 * 1000;
}
