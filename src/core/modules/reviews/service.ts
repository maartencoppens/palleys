import "server-only";
import { randomUUID } from "node:crypto";
import { prisma } from "@/db/client";
import { env } from "@/core/utils/env";
import { createToken, hashToken } from "@/core/utils/tokens";
import { assertRateLimitFor, RateLimitError } from "@/core/utils/rate-limit";
import { sendEmail } from "@/core/networking/external/email-client";
import { localizedPath, toLocale, type Locale } from "@/core/locale/config";
import { sameEmail } from "@/core/modules/returns/utils";
import { getShopSettings } from "@/core/modules/settings/service";
import { isPersonalDelivery, needsShippingAddress } from "@/data/shipping";
import { REVIEW_URL, type ReviewRejectReason } from "@/data/reviews";
import { buildReviewRequestMail } from "./emails";
import { canTransitionReview } from "./status";
import { averageRating, isReviewLinkValid, suggestedDisplayName } from "./utils";
import type {
  AdminReview,
  PublicReview,
  ReviewFormView,
  ReviewLookupInput,
  ReviewModerationInput,
  ReviewStatus,
  ReviewSubmitInput,
  ReviewSummary,
} from "./types";

/*
 * Customer reviews: one per order. The team marks an order as handed over / picked up (Productie) or a parcel as
 * arrived, and the customer gets one mail with a personal link. A customer can also ask for that link on the website
 * with their order number and e-mail address (it always goes to the order's own address). What they write waits for moderation; refusing is
 * only allowed for a reason from the review policy (data/reviews.ts).
 */

export class ReviewAccessError extends Error {}
export class ReviewAlreadySubmittedError extends Error {}
export class ReviewNotFoundError extends Error {}
export class ReviewActionError extends Error {}

// ---------- Asking ----------

/**
 * What made the order "arrive": handed over / picked up for a personal delivery, a parcel marked as arrived.
 * Anything else (shipping a parcel, the emergency step panel) asks nothing.
 */
export type ReviewTrigger = "handed_over" | "delivered";

/**
 * Sends the review mail for an order, once. Never throws: a review mail is a nice-to-have and must not undo the
 * action the team just did. The order is claimed first, so a double click sends one mail; a failed mail gives the
 * claim back, so the next trigger (or pressing again) can retry.
 */
export async function requestReviewForOrder(orderId: string, trigger: ReviewTrigger): Promise<{ mailed: boolean }> {
  try {
    const order = await prisma.order.findUnique({
      where: { id: orderId },
      select: {
        number: true,
        firstName: true,
        email: true,
        locale: true,
        status: true,
        stockOrder: true,
        reviewRequestedAt: true,
        shipment: { select: { deliveryType: true } },
      },
    });
    if (!order || !order.email || order.stockOrder || order.status !== "SHIPPED" || order.reviewRequestedAt) return { mailed: false };
    const type = order.shipment?.deliveryType;
    const fits = trigger === "handed_over" ? isPersonalDelivery(type) : needsShippingAddress(type);
    if (!fits) return { mailed: false };

    const token = createToken();
    const claimed = await prisma.order.updateMany({
      where: { id: orderId, reviewRequestedAt: null },
      data: { reviewRequestedAt: new Date(), reviewTokenHash: hashToken(token) },
    });
    if (claimed.count === 0) return { mailed: false };

    const mailed = await mailReviewLink({ ...order, email: order.email }, token, toLocale(order.locale), `review-request-${orderId}`);
    if (!mailed) {
      await prisma.order.updateMany({ where: { id: orderId }, data: { reviewRequestedAt: null, reviewTokenHash: null } });
      console.warn(`[reviews] no review mail for ${order.number} (mail not configured or failed)`);
    }
    return { mailed };
  } catch (error) {
    console.error("[reviews] request failed:", error instanceof Error ? error.message : error);
    return { mailed: false };
  }
}

/** The mail with the personal link. False when it couldn't go (mail not configured, Resend refused). */
async function mailReviewLink(order: { number: string; firstName: string; email: string }, token: string, locale: Locale, idempotencyKey: string) {
  // The token travels in the fragment: browsers never send it to a server, so it stays out of logs and Referer headers.
  const link = `${env.APP_URL}${localizedPath(REVIEW_URL, locale)}#t=${token}`;
  try {
    const { company } = await getShopSettings();
    return await sendEmail({ to: order.email, ...buildReviewRequestMail({ ...order, locale }, link, { company }), idempotencyKey });
  } catch (error) {
    console.error(`[reviews] mail for ${order.number} failed:`, error instanceof Error ? error.message : error);
    return false;
  }
}

/**
 * "Write a review" on the website. When the order number and address match a received order without a review, a fresh
 * link goes to the order's address (an older link stops working) and the automatic mail won't come anymore. Silent in
 * every other case, so the form never tells whether an order exists.
 */
export async function requestReviewLink(input: ReviewLookupInput) {
  try {
    await assertRateLimitFor("reviewLookupOrder", input.orderNumber);
  } catch (error) {
    if (error instanceof RateLimitError) return;
    throw error;
  }
  const order = await prisma.order.findUnique({
    where: { number: input.orderNumber },
    select: {
      id: true,
      number: true,
      firstName: true,
      email: true,
      locale: true,
      status: true,
      stockOrder: true,
      reviewTokenHash: true,
      reviewRequestedAt: true,
      review: { select: { id: true } },
    },
  });
  if (!order || !order.email || !sameEmail(order.email, input.email)) return;
  if (order.status !== "SHIPPED" || order.stockOrder || order.review) return;

  const token = createToken();
  await prisma.order.update({ where: { id: order.id }, data: { reviewTokenHash: hashToken(token), reviewRequestedAt: new Date() } });
  const mailed = await mailReviewLink({ ...order, email: order.email }, token, toLocale(input.locale ?? order.locale), `review-link-${randomUUID()}`);
  // Nothing went out: the earlier link (if any) keeps working.
  if (!mailed) {
    await prisma.order.update({ where: { id: order.id }, data: { reviewTokenHash: order.reviewTokenHash, reviewRequestedAt: order.reviewRequestedAt } });
  }
}

// ---------- The customer ----------

async function orderForToken(token: string) {
  const order = await prisma.order.findUnique({
    where: { reviewTokenHash: hashToken(token) },
    select: { id: true, number: true, firstName: true, lastName: true, locale: true, reviewRequestedAt: true, review: { select: { id: true } } },
  });
  if (!order || !isReviewLinkValid(order.reviewRequestedAt)) throw new ReviewAccessError();
  return order;
}

export async function openReviewForm(token: string): Promise<ReviewFormView> {
  const order = await orderForToken(token);
  if (order.review) return { state: "submitted", firstName: order.firstName };
  return { state: "open", firstName: order.firstName, orderNumber: order.number, suggestedName: suggestedDisplayName(order.firstName, order.lastName) };
}

export async function submitReview(input: ReviewSubmitInput) {
  const order = await orderForToken(input.token);
  if (order.review) throw new ReviewAlreadySubmittedError();
  try {
    await prisma.review.create({
      data: { orderId: order.id, rating: input.rating, body: input.body, displayName: input.displayName, locale: toLocale(order.locale) },
    });
  } catch (error) {
    // Two tabs at once: the unique orderId keeps it at one.
    if ((error as { code?: string }).code === "P2002") throw new ReviewAlreadySubmittedError();
    throw error;
  }
  return { ok: true as const };
}

// ---------- The website ----------

const toPublic = (review: { id: string; rating: number; body: string; displayName: string; createdAt: Date; reply: string | null }): PublicReview => ({
  id: review.id,
  rating: review.rating,
  body: review.body,
  displayName: review.displayName,
  createdAt: review.createdAt.toISOString(),
  reply: review.reply,
});

/** The newest published reviews and the average over all published ones. */
export async function getPublishedReviews(limit: number): Promise<{ summary: ReviewSummary; reviews: PublicReview[] }> {
  const [ratings, rows] = await Promise.all([
    prisma.review.findMany({ where: { status: "PUBLISHED" }, select: { rating: true } }),
    prisma.review.findMany({ where: { status: "PUBLISHED" }, orderBy: { createdAt: "desc" }, take: limit }),
  ]);
  const values = ratings.map((row) => row.rating);
  return { summary: { count: values.length, average: averageRating(values) }, reviews: rows.map(toPublic) };
}

// ---------- Backoffice ----------

export async function listReviewsForAdmin(status: ReviewStatus): Promise<AdminReview[]> {
  const rows = await prisma.review.findMany({
    where: { status },
    orderBy: { createdAt: status === "PENDING" ? "asc" : "desc" },
    take: 200,
    include: { order: { select: { id: true, number: true, firstName: true, lastName: true } } },
  });
  return rows.map((row) => ({
    ...toPublic(row),
    status: row.status,
    locale: row.locale,
    rejectReason: (row.rejectReason as ReviewRejectReason | null) ?? null,
    moderatedBy: row.moderatedBy,
    moderatedAt: row.moderatedAt?.toISOString() ?? null,
    repliedBy: row.repliedBy,
    order: { id: row.order.id, number: row.order.number, customerName: `${row.order.firstName} ${row.order.lastName}` },
  }));
}

export async function countPendingReviews() {
  return prisma.review.count({ where: { status: "PENDING" } });
}

/** The review on an order, for the order page in the backoffice. */
export async function getReviewForOrder(orderId: string) {
  return prisma.review.findUnique({ where: { orderId }, select: { id: true, rating: true, status: true } });
}

export async function moderateReview(id: string, input: ReviewModerationInput, adminName: string) {
  const review = await prisma.review.findUnique({ where: { id }, select: { status: true } });
  if (!review) throw new ReviewNotFoundError(id);

  if (input.action === "reply") {
    const reply = input.reply || null;
    await prisma.review.update({
      where: { id },
      data: { reply, repliedBy: reply ? adminName : null, repliedAt: reply ? new Date() : null },
    });
    return { id };
  }

  const to: ReviewStatus = input.action === "publish" ? "PUBLISHED" : "REJECTED";
  if (!canTransitionReview(review.status, to)) throw new ReviewActionError("Deze stap kan niet vanuit de huidige status");
  // Conditional on the status we read: two admins at once can't both move it.
  const { count } = await prisma.review.updateMany({
    where: { id, status: review.status },
    data: {
      status: to,
      rejectReason: input.action === "reject" ? input.reason : null,
      moderatedBy: adminName,
      moderatedAt: new Date(),
    },
  });
  if (count === 0) throw new ReviewActionError("Deze review is intussen gewijzigd");
  return { id, status: to };
}
