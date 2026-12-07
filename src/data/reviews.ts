// Customer reviews (core/modules/reviews). No server-only imports: the review form uses the limits too.

// The page behind the link in the review mail; the token travels in the fragment (#t=...), like /retour.
export const REVIEW_URL = "/review";

// How long the link in the review mail works, counted from the mail.
export const REVIEW_LINK_VALID_DAYS = 60;

export const REVIEW_LIMITS = {
  body: { min: 10, max: 1000 },
  displayName: 40,
  reply: 1000,
} as const;

// How many published reviews the carousel on the homepage shows, newest first.
export const HOME_REVIEW_COUNT = 10;

/*
 * The only reasons to refuse a review (LEGAL-REVIEW: they are the reviewbeleid shown under the reviews,
 * core/locale/messages → reviews.policy). A negative review that breaks none of these is published.
 */
export const REVIEW_REJECT_REASONS = {
  offensive: "Beledigend, discriminerend of grof",
  personal_data: "Bevat persoonsgegevens van iemand",
  off_topic: "Gaat niet over de bestelling of Palleys",
  spam: "Spam, reclame of links",
} as const;
export type ReviewRejectReason = keyof typeof REVIEW_REJECT_REASONS;
export const REVIEW_REJECT_REASON_KEYS = Object.keys(REVIEW_REJECT_REASONS) as [ReviewRejectReason, ...ReviewRejectReason[]];
