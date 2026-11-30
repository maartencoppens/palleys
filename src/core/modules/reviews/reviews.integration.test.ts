import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

/*
 * Reviews against the local database, with Resend mocked: the mail when the team hands an order over or marks a parcel
 * as arrived (through the real backoffice actions), the link from the website, the review form, moderation and what
 * the website shows. The unique constraints and the cascade on Order are the database's own, so they're tested here.
 */

const mail = vi.hoisted(() => ({ sent: [] as { to: string; subject: string; text: string; idempotencyKey: string }[], ok: true }));

vi.mock("@/core/networking/external/email-client", () => ({
  isEmailConfigured: () => true,
  EmailError: class extends Error {},
  sendEmail: async (message: { to: string; subject: string; text: string; idempotencyKey: string }) => {
    if (!mail.ok) return false;
    mail.sent.push(message);
    return true;
  },
}));

const { prisma } = await import("@/db/client");
const { updateOrderStatus } = await import("@/core/modules/orders/admin");
const { setDeliveredOn } = await import("@/core/modules/returns/service");
const {
  getPublishedReviews,
  listReviewsForAdmin,
  moderateReview,
  openReviewForm,
  requestReviewLink,
  submitReview,
  ReviewAccessError,
  ReviewAlreadySubmittedError,
} = await import("./service");
const { reviewLookupSchema, reviewSubmitSchema } = await import("./types");

const ADMIN = "Test Admin";
const createdOrders: string[] = [];
// Every order line needs one product (OrderItem_one_product_check): a collectible keeps these orders out of the AI pipeline.
let collectibleId = "";

beforeAll(async () => {
  const suffix = randomUUID().slice(0, 8);
  const collectible = await prisma.collectible.create({ data: { slug: `review-test-${suffix}`, name: "Review testmodel", priceCents: 1995 } });
  collectibleId = collectible.id;
});

/** A paid order with everything ticked off, ready to leave: picked up, handed over or sent as a parcel. */
async function readyOrder({
  deliveryType = "PICKUP",
  email = `klant-${randomUUID().slice(0, 8)}@example.be`,
  locale = "nl",
  stockOrder = false,
}: { deliveryType?: "PICKUP" | "HANDOVER" | "HOME"; email?: string | null; locale?: string; stockOrder?: boolean } = {}) {
  const id = randomUUID();
  const number = `PLY9${Math.floor(Math.random() * 1e8)}`;
  await prisma.order.create({
    data: {
      id,
      number,
      status: "PAID",
      firstName: "Review",
      lastName: "Tester",
      email,
      locale,
      stockOrder,
      country: "BE",
      street: deliveryType === "HOME" ? "Teststraat" : null,
      houseNumber: deliveryType === "HOME" ? "1" : null,
      postalCode: deliveryType === "HOME" ? "9000" : null,
      city: deliveryType === "HOME" ? "Gent" : null,
      subtotalCents: 2799,
      shippingCents: 0,
      vatCents: 0,
      totalCents: 2799,
      paidAt: new Date(),
      statusTokenHash: randomUUID(),
      items: {
        create: {
          position: 1,
          collectibleId,
          productCode: "C-CLP-HOND",
          size: "M",
          title: "Review testmodel",
          unitCents: 2799,
          checkedInAt: new Date(),
          checkedInBy: ADMIN,
        },
      },
      shipment: {
        create: {
          provider: deliveryType === "HOME" ? "static" : "manual",
          deliveryOptionId: deliveryType === "HOME" ? "be-postnl-home" : deliveryType === "PICKUP" ? "be-pickup-kantienberg" : "handover",
          deliveryType,
          carrier: deliveryType === "HOME" ? "PostNL" : "Palleys",
          label: deliveryType,
          priceCents: 0,
        },
      },
    },
  });
  createdOrders.push(id);
  return { id, number, email };
}

const tokenFromLastMail = () => {
  const token = /#t=([A-Za-z0-9_-]+)/.exec(mail.sent.at(-1)?.text ?? "")?.[1];
  if (!token) throw new Error("No review link in the last mail");
  return token;
};

const reviewInput = (token: string, overrides: Record<string, unknown> = {}) =>
  reviewSubmitSchema.parse({ token, rating: 5, body: "Prachtig, lijkt echt op onze hond!", displayName: "Review T.", ...overrides });

beforeEach(() => {
  mail.sent.length = 0;
  mail.ok = true;
});

afterAll(async () => {
  // Reviews go with their order (onDelete: Cascade).
  await prisma.orderItem.deleteMany({ where: { orderId: { in: createdOrders } } });
  await prisma.shipment.deleteMany({ where: { orderId: { in: createdOrders } } });
  await prisma.orderStatusChange.deleteMany({ where: { orderId: { in: createdOrders } } });
  await prisma.order.deleteMany({ where: { id: { in: createdOrders } } });
  await prisma.collectible.deleteMany({ where: { id: collectibleId } });
  await prisma.$disconnect();
});

describe("the review mail from the backoffice", () => {
  it("goes once a pickup is marked as picked up, and only once", async () => {
    const order = await readyOrder({ deliveryType: "PICKUP" });
    await updateOrderStatus(order.id, { status: "SHIPPED" }, ADMIN);
    expect(mail.sent).toHaveLength(1);
    expect(mail.sent[0].to).toBe(order.email);
    expect(mail.sent[0].text).toContain("/review#t=");

    const row = await prisma.order.findUniqueOrThrow({ where: { id: order.id }, select: { reviewRequestedAt: true, reviewTokenHash: true } });
    expect(row.reviewRequestedAt).not.toBeNull();
    expect(row.reviewTokenHash).toMatch(/^[0-9a-f]{64}$/);
  });

  it("goes when an order is handed over in person", async () => {
    const order = await readyOrder({ deliveryType: "HANDOVER", locale: "en" });
    await updateOrderStatus(order.id, { status: "SHIPPED" }, ADMIN);
    expect(mail.sent).toHaveLength(1);
    expect(mail.sent[0].text).toContain("/en/review#t=");
  });

  it("waits for a parcel until it's marked as arrived, not when it's sent", async () => {
    const order = await readyOrder({ deliveryType: "HOME" });
    await updateOrderStatus(order.id, { status: "SHIPPED", trackingCode: "3SABC123" }, ADMIN);
    expect(mail.sent).toHaveLength(0);

    const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Brussels" }).format(new Date());
    await setDeliveredOn(order.id, today, ADMIN);
    expect(mail.sent).toHaveLength(1);

    // Correcting the date (or clearing it) never mails again.
    await setDeliveredOn(order.id, null, ADMIN);
    await setDeliveredOn(order.id, today, ADMIN);
    expect(mail.sent).toHaveLength(1);
  });

  it("is never sent for an order without e-mail address or a stock order", async () => {
    const manual = await readyOrder({ email: null });
    const stock = await readyOrder({ stockOrder: true });
    await updateOrderStatus(manual.id, { status: "SHIPPED" }, ADMIN);
    await updateOrderStatus(stock.id, { status: "SHIPPED" }, ADMIN);
    expect(mail.sent).toHaveLength(0);
  });

  it("doesn't block marking an order when the mail fails, and can go later", async () => {
    const order = await readyOrder({ deliveryType: "HOME" });
    await updateOrderStatus(order.id, { status: "SHIPPED" }, ADMIN);
    mail.ok = false;
    const day = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Brussels" }).format(new Date());
    vi.spyOn(console, "warn").mockImplementation(() => {});
    await expect(setDeliveredOn(order.id, day, ADMIN)).resolves.toMatchObject({ deliveredOn: day });
    expect((await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).reviewRequestedAt).toBeNull();

    mail.ok = true;
    await setDeliveredOn(order.id, day, ADMIN);
    expect(mail.sent).toHaveLength(1);
  });
});

describe("the review form", () => {
  it("goes from the mail link to a review waiting for moderation", async () => {
    const order = await readyOrder();
    await updateOrderStatus(order.id, { status: "SHIPPED" }, ADMIN);
    const token = tokenFromLastMail();

    expect(await openReviewForm(token)).toEqual({ state: "open", firstName: "Review", orderNumber: order.number, suggestedName: "Review T." });
    await submitReview(reviewInput(token));
    expect(await openReviewForm(token)).toEqual({ state: "submitted", firstName: "Review" });

    const review = await prisma.review.findUniqueOrThrow({ where: { orderId: order.id } });
    expect(review).toMatchObject({ rating: 5, status: "PENDING", displayName: "Review T.", locale: "nl" });
  });

  it("keeps it at one review per order, also when two arrive at once", async () => {
    const order = await readyOrder();
    await updateOrderStatus(order.id, { status: "SHIPPED" }, ADMIN);
    const token = tokenFromLastMail();
    const results = await Promise.allSettled([submitReview(reviewInput(token)), submitReview(reviewInput(token, { rating: 1 }))]);
    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    const rejected = results.find((result) => result.status === "rejected") as PromiseRejectedResult;
    expect(rejected.reason).toBeInstanceOf(ReviewAlreadySubmittedError);
    expect(await prisma.review.count({ where: { orderId: order.id } })).toBe(1);
  });

  it("refuses a link that expired", async () => {
    const order = await readyOrder();
    await updateOrderStatus(order.id, { status: "SHIPPED" }, ADMIN);
    const token = tokenFromLastMail();
    await prisma.order.update({ where: { id: order.id }, data: { reviewRequestedAt: new Date(Date.now() - 61 * 24 * 60 * 60 * 1000) } });
    await expect(openReviewForm(token)).rejects.toBeInstanceOf(ReviewAccessError);
  });
});

describe("asking for the link on the website", () => {
  it("mails a working link to the order's address", async () => {
    const order = await readyOrder({ email: "Lookup.Test@Example.be" });
    await updateOrderStatus(order.id, { status: "SHIPPED" }, ADMIN);
    const fromMail = tokenFromLastMail();
    mail.sent.length = 0;

    await requestReviewLink(reviewLookupSchema.parse({ orderNumber: order.number.toLowerCase(), email: " lookup.test@example.BE " }));
    expect(mail.sent).toHaveLength(1);
    expect(mail.sent[0].to).toBe("Lookup.Test@Example.be");
    await expect(openReviewForm(tokenFromLastMail())).resolves.toMatchObject({ state: "open" });
    // The earlier link no longer works.
    await expect(openReviewForm(fromMail)).rejects.toBeInstanceOf(ReviewAccessError);
  });

  it("sends nothing for the wrong address or an order that's still in production", async () => {
    const shipped = await readyOrder();
    await updateOrderStatus(shipped.id, { status: "SHIPPED" }, ADMIN);
    const open = await readyOrder();
    mail.sent.length = 0;

    await requestReviewLink(reviewLookupSchema.parse({ orderNumber: shipped.number, email: "iemand.anders@example.be" }));
    await requestReviewLink(reviewLookupSchema.parse({ orderNumber: open.number, email: open.email! }));
    expect(mail.sent).toHaveLength(0);
  });

  it("stops after a few requests per order number within the hour", async () => {
    const order = await readyOrder();
    await updateOrderStatus(order.id, { status: "SHIPPED" }, ADMIN);
    mail.sent.length = 0;
    const input = reviewLookupSchema.parse({ orderNumber: order.number, email: order.email! });
    for (let i = 0; i < 5; i++) await requestReviewLink(input);
    expect(mail.sent).toHaveLength(3);
  });
});

describe("moderation and the website", () => {
  async function submitted(rating: number) {
    const order = await readyOrder();
    await updateOrderStatus(order.id, { status: "SHIPPED" }, ADMIN);
    await submitReview(reviewInput(tokenFromLastMail(), { rating, body: `Testreview met ${rating} sterren ${randomUUID()}` }));
    return prisma.review.findUniqueOrThrow({ where: { orderId: order.id } });
  }

  it("shows a review on the website only after it's published, and takes it off again when refused", async () => {
    const review = await submitted(2);
    const visible = async () => (await getPublishedReviews(1000)).reviews.some((row) => row.id === review.id);

    expect(await visible()).toBe(false);
    expect((await listReviewsForAdmin("PENDING")).some((row) => row.id === review.id)).toBe(true);

    await moderateReview(review.id, { action: "publish" }, ADMIN);
    expect(await visible()).toBe(true);

    await moderateReview(review.id, { action: "reply", reply: "Jammer! We nemen contact op." }, ADMIN);
    expect((await getPublishedReviews(1000)).reviews.find((row) => row.id === review.id)?.reply).toBe("Jammer! We nemen contact op.");

    await moderateReview(review.id, { action: "reject", reason: "personal_data" }, ADMIN);
    expect(await visible()).toBe(false);
    expect(await prisma.review.findUniqueOrThrow({ where: { id: review.id } })).toMatchObject({ status: "REJECTED", rejectReason: "personal_data" });
  });

  it("counts published reviews in the average", async () => {
    const before = await getPublishedReviews(1);
    const review = await submitted(1);
    await moderateReview(review.id, { action: "publish" }, ADMIN);
    const after = await getPublishedReviews(1);
    expect(after.summary.count).toBe(before.summary.count + 1);
    expect(after.reviews[0].id).toBe(review.id);
  });

  it("deletes the review along with its order", async () => {
    const review = await submitted(4);
    await prisma.orderItem.deleteMany({ where: { orderId: review.orderId } });
    await prisma.shipment.deleteMany({ where: { orderId: review.orderId } });
    await prisma.orderStatusChange.deleteMany({ where: { orderId: review.orderId } });
    await prisma.order.delete({ where: { id: review.orderId } });
    expect(await prisma.review.findUnique({ where: { id: review.id } })).toBeNull();
  });
});
