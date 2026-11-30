import { z } from "zod";
import { normalizeOrderNumber } from "@/core/modules/returns/utils";
import { isOrderRef } from "@/core/utils/naming";
import { FIELD_LIMITS } from "@/data/checkout";
import { REVIEW_LIMITS, REVIEW_REJECT_REASON_KEYS, type ReviewRejectReason } from "@/data/reviews";

export type ReviewStatus = "PENDING" | "PUBLISHED" | "REJECTED";

const token = z.string().min(20).max(128);

/**
 * "Write a review" on the website: order number + the address it was ordered with. The link goes to that address only,
 * and the answer never says whether the order exists.
 */
export const reviewLookupSchema = z.object({
  orderNumber: z.string().max(40).transform(normalizeOrderNumber).refine(isOrderRef, "Invalid order number"),
  email: z.string().trim().toLowerCase().pipe(z.email().max(FIELD_LIMITS.email)),
  locale: z.string().max(5).optional(),
});
export type ReviewLookupInput = z.infer<typeof reviewLookupSchema>;

/** Opening the review page with the token from the mail link. */
export const reviewFormRequestSchema = z.object({ token });

export const reviewSubmitSchema = z.object({
  token,
  rating: z.number().int().min(1).max(5),
  body: z.string().trim().min(REVIEW_LIMITS.body.min).max(REVIEW_LIMITS.body.max),
  displayName: z.string().trim().min(1).max(REVIEW_LIMITS.displayName),
});
export type ReviewSubmitInput = z.infer<typeof reviewSubmitSchema>;

/** What the team does with a review in the backoffice. */
export const reviewModerationSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("publish") }),
  z.object({ action: z.literal("reject"), reason: z.enum(REVIEW_REJECT_REASON_KEYS) }),
  // Empty = remove our reply.
  z.object({ action: z.literal("reply"), reply: z.string().trim().max(REVIEW_LIMITS.reply) }),
]);
export type ReviewModerationInput = z.infer<typeof reviewModerationSchema>;

/** The review page: who is reviewing what. Never more than the first name and the order number. */
export type ReviewFormView =
  | { state: "open"; firstName: string; orderNumber: string; suggestedName: string }
  | { state: "submitted"; firstName: string };

/** A review as the website shows it. */
export type PublicReview = {
  id: string;
  rating: number;
  body: string;
  displayName: string;
  /** When it was written (ISO). */
  createdAt: string;
  reply: string | null;
};

export type ReviewSummary = { count: number; /** Rounded to one decimal; null without reviews. */ average: number | null };

export type AdminReview = PublicReview & {
  status: ReviewStatus;
  locale: string;
  rejectReason: ReviewRejectReason | null;
  moderatedBy: string | null;
  moderatedAt: string | null;
  repliedBy: string | null;
  order: { id: string; number: string; customerName: string };
};
