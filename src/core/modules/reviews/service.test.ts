import { beforeEach, describe, expect, it, vi } from "vitest";

/*
 * The review service with an in-memory stand-in for the database and Resend: when the mail goes (and when not), the
 * link from the website, the review form, submitting, moderation and what the website shows. The real database is
 * covered by reviews.integration.test.ts.
 */

vi.mock("server-only", () => ({}));

type FakeOrder = {
  id: string;
  number: string;
  firstName: string;
  lastName: string;
  email: string | null;
  locale: string;
  status: string;
  stockOrder: boolean;
  reviewTokenHash: string | null;
  reviewRequestedAt: Date | null;
  shipment: { deliveryType: string } | null;
};
type FakeReview = {
  id: string;
  orderId: string;
  rating: number;
  body: string;
  displayName: string;
  locale: string;
  status: "PENDING" | "PUBLISHED" | "REJECTED";
  rejectReason: string | null;
  moderatedBy: string | null;
  moderatedAt: Date | null;
  reply: string | null;
  repliedBy: string | null;
  repliedAt: Date | null;
  createdAt: Date;
};

const db = vi.hoisted(() => ({
  orders: [] as FakeOrder[],
  reviews: [] as FakeReview[],
  nextId: 1,
  // Set to make the next review.create fail like a second tab writing at the same moment.
  raceOnCreate: false,
}));
const mail = vi.hoisted(() => ({ sent: [] as { to: string; subject: string; text: string; idempotencyKey: string }[], result: true as boolean | "throw" }));
const limits = vi.hoisted(() => ({ blocked: new Set<string>() }));

/** Picks the selected fields like Prisma does: a nested select or `true`. */
function pick(row: Record<string, unknown>, select?: Record<string, unknown>) {
  if (!select) return { ...row };
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(select)) {
    if (!value) continue;
    const field = row[key];
    out[key] = value === true || field === null || field === undefined ? (field ?? null) : pick(field as Record<string, unknown>, (value as { select?: Record<string, unknown> }).select);
  }
  return out;
}

function withReview(order: FakeOrder) {
  const review = db.reviews.find((row) => row.orderId === order.id) ?? null;
  return { ...order, review };
}

function matches<T extends Record<string, unknown>>(row: T, where: Record<string, unknown>) {
  return Object.entries(where).every(([key, value]) => row[key] === value);
}

vi.mock("@/db/client", () => ({
  prisma: {
    order: {
      findUnique: async ({ where, select }: { where: Partial<FakeOrder>; select?: Record<string, unknown> }) => {
        const order = db.orders.find((row) => matches(row, where));
        return order ? pick(withReview(order), select) : null;
      },
      updateMany: async ({ where, data }: { where: Partial<FakeOrder>; data: Partial<FakeOrder> }) => {
        const rows = db.orders.filter((row) => matches(row, where));
        for (const row of rows) Object.assign(row, data);
        return { count: rows.length };
      },
      update: async ({ where, data }: { where: { id: string }; data: Partial<FakeOrder> }) => {
        const row = db.orders.find((order) => order.id === where.id);
        if (!row) throw new Error("not found");
        return Object.assign(row, data);
      },
    },
    review: {
      create: async ({ data }: { data: Pick<FakeReview, "orderId" | "rating" | "body" | "displayName" | "locale"> }) => {
        if (db.raceOnCreate || db.reviews.some((row) => row.orderId === data.orderId)) {
          db.raceOnCreate = false;
          throw Object.assign(new Error("Unique constraint failed"), { code: "P2002" });
        }
        const review: FakeReview = {
          id: `review-${db.nextId++}`,
          status: "PENDING",
          rejectReason: null,
          moderatedBy: null,
          moderatedAt: null,
          reply: null,
          repliedBy: null,
          repliedAt: null,
          createdAt: new Date(Date.now() + db.nextId),
          ...data,
        };
        db.reviews.push(review);
        return review;
      },
      findMany: async ({
        where,
        orderBy,
        take,
        select,
        include,
      }: {
        where: { status: string };
        orderBy?: { createdAt: "asc" | "desc" };
        take?: number;
        select?: Record<string, unknown>;
        include?: { order: { select: Record<string, unknown> } };
      }) => {
        let rows = db.reviews.filter((row) => row.status === where.status);
        if (orderBy) rows = [...rows].sort((a, b) => (orderBy.createdAt === "asc" ? 1 : -1) * (a.createdAt.getTime() - b.createdAt.getTime()));
        if (take) rows = rows.slice(0, take);
        return rows.map((row) => {
          if (select) return pick(row, select);
          if (include) return { ...row, order: pick(db.orders.find((order) => order.id === row.orderId)!, include.order.select) };
          return { ...row };
        });
      },
      findUnique: async ({ where, select }: { where: { id?: string; orderId?: string }; select?: Record<string, unknown> }) => {
        const row = db.reviews.find((review) => matches(review, where));
        return row ? pick(row, select) : null;
      },
      updateMany: async ({ where, data }: { where: Partial<FakeReview>; data: Partial<FakeReview> }) => {
        const rows = db.reviews.filter((row) => matches(row, where));
        for (const row of rows) Object.assign(row, data);
        return { count: rows.length };
      },
      update: async ({ where, data }: { where: { id: string }; data: Partial<FakeReview> }) => {
        const row = db.reviews.find((review) => review.id === where.id);
        if (!row) throw new Error("not found");
        return Object.assign(row, data);
      },
      count: async ({ where }: { where: { status: string } }) => db.reviews.filter((row) => row.status === where.status).length,
    },
  },
}));

vi.mock("@/core/networking/external/email-client", () => ({
  sendEmail: async (message: { to: string; subject: string; text: string; idempotencyKey: string }) => {
    if (mail.result === "throw") throw new Error("Resend down");
    if (mail.result) mail.sent.push(message);
    return mail.result;
  },
}));

vi.mock("@/core/modules/settings/service", () => ({
  getShopSettings: async () => ({ company: { legalName: "Palleys", address: "Gent", email: "hallo@palleys.test" } }),
}));

vi.mock("@/core/utils/env", () => ({ env: { APP_URL: "https://palleys.test" } }));

vi.mock("@/core/utils/rate-limit", () => {
  class RateLimitError extends Error {
    constructor(public readonly retryAfterSeconds = 60) {
      super("Too many requests");
    }
  }
  return {
    RateLimitError,
    assertRateLimitFor: async (name: string, subject: string) => {
      if (limits.blocked.has(`${name}:${subject}`)) throw new RateLimitError();
    },
  };
});

const { hashToken } = await import("@/core/utils/tokens");
const service = await import("./service");
const {
  getPublishedReviews,
  listReviewsForAdmin,
  moderateReview,
  openReviewForm,
  requestReviewForOrder,
  requestReviewLink,
  submitReview,
  ReviewAccessError,
  ReviewActionError,
  ReviewAlreadySubmittedError,
  ReviewNotFoundError,
  countPendingReviews,
  getReviewForOrder,
} = service;

const DAY = 24 * 60 * 60 * 1000;

function addOrder(overrides: Partial<FakeOrder> = {}): FakeOrder {
  const id = `order-${db.nextId++}`;
  const order: FakeOrder = {
    id,
    number: `PLY${1000 + db.nextId}`,
    firstName: "Lotte",
    lastName: "Vermeulen",
    email: "lotte@example.be",
    locale: "nl",
    status: "SHIPPED",
    stockOrder: false,
    reviewTokenHash: null,
    reviewRequestedAt: null,
    shipment: { deliveryType: "PICKUP" },
    ...overrides,
  };
  db.orders.push(order);
  return order;
}

/** The token from the link in the last mail. */
function tokenFromLastMail() {
  const text = mail.sent.at(-1)?.text ?? "";
  const token = /#t=([A-Za-z0-9_-]+)/.exec(text)?.[1];
  if (!token) throw new Error(`No link in the mail: ${text}`);
  return token;
}

beforeEach(() => {
  db.orders.length = 0;
  db.reviews.length = 0;
  db.raceOnCreate = false;
  mail.sent.length = 0;
  mail.result = true;
  limits.blocked.clear();
  vi.restoreAllMocks();
});

// ---------------------------------------------------------------------------------------------------------------------

describe("requestReviewForOrder: when the mail goes", () => {
  it("mails a picked-up order once it's handed over", async () => {
    const order = addOrder({ shipment: { deliveryType: "PICKUP" } });
    expect(await requestReviewForOrder(order.id, "handed_over")).toEqual({ mailed: true });
    expect(mail.sent).toHaveLength(1);
    expect(mail.sent[0]).toMatchObject({ to: "lotte@example.be", idempotencyKey: `review-request-${order.id}` });
    expect(order.reviewRequestedAt).toBeInstanceOf(Date);
    expect(order.reviewTokenHash).toBe(hashToken(tokenFromLastMail()));
  });

  it("mails an order handed over in person", async () => {
    const order = addOrder({ shipment: { deliveryType: "HANDOVER" } });
    expect(await requestReviewForOrder(order.id, "handed_over")).toEqual({ mailed: true });
  });

  it("mails a parcel only when it's marked as arrived, not when it's handed over", async () => {
    for (const deliveryType of ["HOME", "SERVICE_POINT"]) {
      const order = addOrder({ shipment: { deliveryType } });
      expect(await requestReviewForOrder(order.id, "handed_over")).toEqual({ mailed: false });
      expect(await requestReviewForOrder(order.id, "delivered")).toEqual({ mailed: true });
    }
    expect(mail.sent).toHaveLength(2);
  });

  it("never mails a pickup on the 'arrived' trigger", async () => {
    const order = addOrder({ shipment: { deliveryType: "PICKUP" } });
    expect(await requestReviewForOrder(order.id, "delivered")).toEqual({ mailed: false });
    expect(order.reviewRequestedAt).toBeNull();
  });

  it("puts the link in the order's language, with the token in the fragment", async () => {
    addOrder({ locale: "en" });
    await requestReviewForOrder(db.orders[0].id, "handed_over");
    expect(mail.sent[0].text).toMatch(/https:\/\/palleys\.test\/en\/review#t=[A-Za-z0-9_-]{40,}/);
    expect(mail.sent[0].subject).toContain("How do you like your Palley?");
  });

  it("uses the Dutch address without a prefix for a Dutch order", async () => {
    const order = addOrder();
    await requestReviewForOrder(order.id, "handed_over");
    expect(mail.sent[0].text).toMatch(/https:\/\/palleys\.test\/review#t=/);
  });

  it("mails only once, also when pressed twice", async () => {
    const order = addOrder();
    await requestReviewForOrder(order.id, "handed_over");
    const firstHash = order.reviewTokenHash;
    expect(await requestReviewForOrder(order.id, "handed_over")).toEqual({ mailed: false });
    expect(mail.sent).toHaveLength(1);
    expect(order.reviewTokenHash).toBe(firstHash);
  });

  it("mails only once when both triggers happen", async () => {
    const order = addOrder({ shipment: { deliveryType: "HOME" } });
    await requestReviewForOrder(order.id, "delivered");
    await requestReviewForOrder(order.id, "delivered");
    expect(mail.sent).toHaveLength(1);
  });

  it.each([
    ["an order that doesn't exist", null],
    ["an order without e-mail address (added by hand)", { email: null }],
    ["a stock order", { stockOrder: true }],
    ["a paid order that isn't out of the door", { status: "PAID" }],
    ["an order in production", { status: "IN_PRODUCTION" }],
    ["a refunded order", { status: "REFUNDED" }],
    ["a cancelled order", { status: "CANCELLED" }],
    ["an order without shipment", { shipment: null }],
    ["an order that was already asked", { reviewRequestedAt: new Date(), reviewTokenHash: "x" }],
  ] as const)("does nothing for %s", async (_name, overrides) => {
    const id = overrides === null ? "missing" : addOrder(overrides as Partial<FakeOrder>).id;
    expect(await requestReviewForOrder(id, "handed_over")).toEqual({ mailed: false });
    expect(mail.sent).toHaveLength(0);
  });

  it("gives the claim back when the mail isn't configured, so it can be tried again", async () => {
    const order = addOrder();
    mail.result = false;
    vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(await requestReviewForOrder(order.id, "handed_over")).toEqual({ mailed: false });
    expect(order.reviewRequestedAt).toBeNull();
    expect(order.reviewTokenHash).toBeNull();

    mail.result = true;
    expect(await requestReviewForOrder(order.id, "handed_over")).toEqual({ mailed: true });
  });

  it("gives the claim back when Resend throws, and doesn't throw itself", async () => {
    const order = addOrder();
    mail.result = "throw";
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
    await expect(requestReviewForOrder(order.id, "handed_over")).resolves.toEqual({ mailed: false });
    expect(order.reviewRequestedAt).toBeNull();
  });

  it("never throws, even when the database does", async () => {
    const { prisma } = await import("@/db/client");
    vi.spyOn(prisma.order, "findUnique").mockRejectedValueOnce(new Error("db down"));
    vi.spyOn(console, "error").mockImplementation(() => {});
    await expect(requestReviewForOrder("any", "handed_over")).resolves.toEqual({ mailed: false });
  });

  it("makes a new, unguessable token for every order", async () => {
    const a = addOrder();
    const b = addOrder({ email: "jan@example.be" });
    await requestReviewForOrder(a.id, "handed_over");
    const tokenA = tokenFromLastMail();
    await requestReviewForOrder(b.id, "handed_over");
    const tokenB = tokenFromLastMail();
    expect(tokenA).not.toBe(tokenB);
    expect(tokenA.length).toBeGreaterThanOrEqual(43);
    // Only the hash is stored.
    expect(a.reviewTokenHash).not.toBe(tokenA);
  });
});

// ---------------------------------------------------------------------------------------------------------------------

describe("requestReviewLink: asking for the link on the website", () => {
  const input = (order: FakeOrder, overrides = {}) => ({ orderNumber: order.number, email: order.email!, ...overrides });

  it("mails a fresh link to the order's address", async () => {
    const order = addOrder();
    await requestReviewLink(input(order));
    expect(mail.sent).toHaveLength(1);
    expect(mail.sent[0].to).toBe("lotte@example.be");
    expect(order.reviewTokenHash).toBe(hashToken(tokenFromLastMail()));
    expect(order.reviewRequestedAt).toBeInstanceOf(Date);
  });

  it("matches the address without case or spaces", async () => {
    const order = addOrder({ email: "Lotte@Example.be" });
    await requestReviewLink(input(order, { email: " lotte@example.BE " }));
    expect(mail.sent).toHaveLength(1);
    expect(mail.sent[0].to).toBe("Lotte@Example.be");
  });

  it("never mails another address than the order's", async () => {
    const order = addOrder();
    await requestReviewLink(input(order, { email: "aanvaller@example.be" }));
    expect(mail.sent).toHaveLength(0);
    expect(order.reviewTokenHash).toBeNull();
  });

  it("is silent for an order number that doesn't exist", async () => {
    await expect(requestReviewLink({ orderNumber: "PLY9999", email: "lotte@example.be" })).resolves.toBeUndefined();
    expect(mail.sent).toHaveLength(0);
  });

  it.each([
    ["isn't out of the door yet", { status: "PAID" }],
    ["was refunded", { status: "REFUNDED" }],
    ["is a stock order", { stockOrder: true }],
  ] as const)("sends nothing when the order %s", async (_name, overrides) => {
    const order = addOrder(overrides as Partial<FakeOrder>);
    await requestReviewLink(input(order));
    expect(mail.sent).toHaveLength(0);
  });

  it("sends nothing when the order already has a review", async () => {
    const order = addOrder();
    await requestReviewForOrder(order.id, "handed_over");
    await submitReview({ token: tokenFromLastMail(), rating: 5, body: "Super mooi geworden!", displayName: "Lotte V." });
    mail.sent.length = 0;
    await requestReviewLink(input(order));
    expect(mail.sent).toHaveLength(0);
  });

  it("replaces an earlier link: the old one stops working, the new one opens the form", async () => {
    const order = addOrder();
    await requestReviewForOrder(order.id, "handed_over");
    const oldToken = tokenFromLastMail();
    await requestReviewLink(input(order));
    const newToken = tokenFromLastMail();
    expect(newToken).not.toBe(oldToken);
    await expect(openReviewForm(oldToken)).rejects.toBeInstanceOf(ReviewAccessError);
    await expect(openReviewForm(newToken)).resolves.toMatchObject({ state: "open" });
  });

  it("restarts the 60 days of an expired link", async () => {
    const order = addOrder({ reviewRequestedAt: new Date(Date.now() - 90 * DAY), reviewTokenHash: "old" });
    await requestReviewLink(input(order));
    await expect(openReviewForm(tokenFromLastMail())).resolves.toMatchObject({ state: "open" });
  });

  it("stops the automatic mail from coming afterwards", async () => {
    const order = addOrder();
    await requestReviewLink(input(order));
    await requestReviewForOrder(order.id, "handed_over");
    expect(mail.sent).toHaveLength(1);
  });

  it("uses a new idempotency key per request, so Resend doesn't drop a second ask", async () => {
    const order = addOrder();
    await requestReviewLink(input(order));
    await requestReviewLink(input(order));
    expect(mail.sent).toHaveLength(2);
    expect(mail.sent[0].idempotencyKey).not.toBe(mail.sent[1].idempotencyKey);
  });

  it("writes in the language of the website it was asked on", async () => {
    const order = addOrder({ locale: "nl" });
    await requestReviewLink(input(order, { locale: "en" }));
    expect(mail.sent[0].text).toContain("https://palleys.test/en/review#t=");
  });

  it("keeps the earlier link when the mail fails", async () => {
    const order = addOrder();
    await requestReviewForOrder(order.id, "handed_over");
    const token = tokenFromLastMail();
    const before = { hash: order.reviewTokenHash, at: order.reviewRequestedAt };
    mail.result = false;
    await requestReviewLink(input(order));
    expect(order.reviewTokenHash).toBe(before.hash);
    expect(order.reviewRequestedAt).toBe(before.at);
    await expect(openReviewForm(token)).resolves.toMatchObject({ state: "open" });
  });

  it("stays silent when the per-order limit is reached", async () => {
    const order = addOrder();
    limits.blocked.add(`reviewLookupOrder:${order.number}`);
    await expect(requestReviewLink(input(order))).resolves.toBeUndefined();
    expect(mail.sent).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------------------------------------------------

describe("openReviewForm and submitReview", () => {
  async function linkFor(overrides: Partial<FakeOrder> = {}) {
    const order = addOrder(overrides);
    await requestReviewForOrder(order.id, order.shipment?.deliveryType === "HOME" ? "delivered" : "handed_over");
    return { order, token: tokenFromLastMail() };
  }
  const review = (token: string, overrides = {}) => ({ token, rating: 4, body: "Mooi gemaakt, kleur klopt bijna.", displayName: "Lotte V.", ...overrides });

  it("opens with the first name, the order number and a suggested name", async () => {
    const { order, token } = await linkFor();
    expect(await openReviewForm(token)).toEqual({ state: "open", firstName: "Lotte", orderNumber: order.number, suggestedName: "Lotte V." });
  });

  it("refuses an unknown token", async () => {
    await expect(openReviewForm("x".repeat(43))).rejects.toBeInstanceOf(ReviewAccessError);
  });

  it("refuses a link older than 60 days", async () => {
    const { order, token } = await linkFor();
    order.reviewRequestedAt = new Date(Date.now() - 61 * DAY);
    await expect(openReviewForm(token)).rejects.toBeInstanceOf(ReviewAccessError);
    await expect(submitReview(review(token))).rejects.toBeInstanceOf(ReviewAccessError);
  });

  it("stores the review as waiting for moderation, in the order's language", async () => {
    const { order, token } = await linkFor({ locale: "en" });
    expect(await submitReview(review(token))).toEqual({ ok: true });
    expect(db.reviews).toEqual([
      expect.objectContaining({ orderId: order.id, rating: 4, displayName: "Lotte V.", status: "PENDING", locale: "en" }),
    ]);
  });

  it("says thanks instead of a form once the review is in", async () => {
    const { token } = await linkFor();
    await submitReview(review(token));
    expect(await openReviewForm(token)).toEqual({ state: "submitted", firstName: "Lotte" });
  });

  it("takes one review per order", async () => {
    const { token } = await linkFor();
    await submitReview(review(token));
    await expect(submitReview(review(token, { rating: 1 }))).rejects.toBeInstanceOf(ReviewAlreadySubmittedError);
    expect(db.reviews).toHaveLength(1);
    expect(db.reviews[0].rating).toBe(4);
  });

  it("turns a race between two tabs into 'already submitted'", async () => {
    const { token } = await linkFor();
    db.raceOnCreate = true;
    await expect(submitReview(review(token))).rejects.toBeInstanceOf(ReviewAlreadySubmittedError);
  });

  it("passes other database errors on", async () => {
    const { token } = await linkFor();
    const { prisma } = await import("@/db/client");
    vi.spyOn(prisma.review, "create").mockRejectedValueOnce(new Error("db down"));
    await expect(submitReview(review(token))).rejects.toThrow("db down");
  });

  it("can't review another order with your own link", async () => {
    const mine = await linkFor();
    const other = await linkFor({ email: "jan@example.be", firstName: "Jan" });
    await submitReview(review(mine.token));
    expect(db.reviews[0].orderId).toBe(mine.order.id);
    expect(db.reviews[0].orderId).not.toBe(other.order.id);
  });
});

// ---------------------------------------------------------------------------------------------------------------------

describe("moderation", () => {
  async function pendingReview(rating = 4, overrides: Partial<FakeOrder> = {}) {
    const order = addOrder(overrides);
    await requestReviewForOrder(order.id, "handed_over");
    await submitReview({ token: tokenFromLastMail(), rating, body: `Review met ${rating} sterren`, displayName: "Lotte V." });
    return db.reviews.at(-1)!;
  }

  it("publishes a waiting review and records who did it", async () => {
    const review = await pendingReview();
    expect(await moderateReview(review.id, { action: "publish" }, "Maarten")).toEqual({ id: review.id, status: "PUBLISHED" });
    expect(review).toMatchObject({ status: "PUBLISHED", moderatedBy: "Maarten", rejectReason: null });
    expect(review.moderatedAt).toBeInstanceOf(Date);
  });

  it("refuses with a reason from the policy", async () => {
    const review = await pendingReview();
    await moderateReview(review.id, { action: "reject", reason: "personal_data" }, "Maarten");
    expect(review).toMatchObject({ status: "REJECTED", rejectReason: "personal_data" });
  });

  it("can take a published review down, and put a refused one back (clearing the reason)", async () => {
    const review = await pendingReview();
    await moderateReview(review.id, { action: "publish" }, "Maarten");
    await moderateReview(review.id, { action: "reject", reason: "spam" }, "Bavo");
    expect(review).toMatchObject({ status: "REJECTED", rejectReason: "spam", moderatedBy: "Bavo" });
    await moderateReview(review.id, { action: "publish" }, "Maarten");
    expect(review).toMatchObject({ status: "PUBLISHED", rejectReason: null });
  });

  it("refuses a step that isn't allowed", async () => {
    const review = await pendingReview();
    await moderateReview(review.id, { action: "publish" }, "Maarten");
    await expect(moderateReview(review.id, { action: "publish" }, "Maarten")).rejects.toBeInstanceOf(ReviewActionError);
  });

  it("notices when someone else changed it in the meantime", async () => {
    const review = await pendingReview();
    const { prisma } = await import("@/db/client");
    vi.spyOn(prisma.review, "updateMany").mockResolvedValueOnce({ count: 0 } as never);
    await expect(moderateReview(review.id, { action: "publish" }, "Maarten")).rejects.toThrow("intussen gewijzigd");
  });

  it("says when the review doesn't exist", async () => {
    await expect(moderateReview("missing", { action: "publish" }, "Maarten")).rejects.toBeInstanceOf(ReviewNotFoundError);
  });

  it("saves, changes and removes our reply without touching the status", async () => {
    const review = await pendingReview();
    await moderateReview(review.id, { action: "reply", reply: "Bedankt Lotte!" }, "Maarten");
    expect(review).toMatchObject({ reply: "Bedankt Lotte!", repliedBy: "Maarten", status: "PENDING" });
    expect(review.repliedAt).toBeInstanceOf(Date);
    await moderateReview(review.id, { action: "reply", reply: "Bedankt!" }, "Bavo");
    expect(review).toMatchObject({ reply: "Bedankt!", repliedBy: "Bavo" });
    await moderateReview(review.id, { action: "reply", reply: "" }, "Maarten");
    expect(review).toMatchObject({ reply: null, repliedBy: null, repliedAt: null });
  });

  it("counts what's waiting and finds the review on an order", async () => {
    const first = await pendingReview();
    await pendingReview();
    expect(await countPendingReviews()).toBe(2);
    await moderateReview(first.id, { action: "publish" }, "Maarten");
    expect(await countPendingReviews()).toBe(1);
    expect(await getReviewForOrder(first.orderId)).toEqual({ id: first.id, rating: 4, status: "PUBLISHED" });
    expect(await getReviewForOrder("none")).toBeNull();
  });

  it("lists per status for the backoffice: oldest first while waiting, with the order", async () => {
    const a = await pendingReview(5, { firstName: "An", lastName: "Peeters" });
    const b = await pendingReview(3);
    const waiting = await listReviewsForAdmin("PENDING");
    expect(waiting.map((review) => review.id)).toEqual([a.id, b.id]);
    expect(waiting[0]).toMatchObject({
      status: "PENDING",
      rating: 5,
      rejectReason: null,
      order: { id: a.orderId, customerName: "An Peeters" },
    });
    expect(typeof waiting[0].createdAt).toBe("string");
    await moderateReview(b.id, { action: "reject", reason: "off_topic" }, "Maarten");
    expect((await listReviewsForAdmin("REJECTED"))[0]).toMatchObject({ id: b.id, rejectReason: "off_topic", moderatedBy: "Maarten" });
  });
});

// ---------------------------------------------------------------------------------------------------------------------

describe("getPublishedReviews: what the website shows", () => {
  async function published(rating: number) {
    const order = addOrder();
    await requestReviewForOrder(order.id, "handed_over");
    await submitReview({ token: tokenFromLastMail(), rating, body: `Review met ${rating} sterren`, displayName: `Klant ${rating}` });
    const review = db.reviews.at(-1)!;
    await moderateReview(review.id, { action: "publish" }, "Maarten");
    return review;
  }

  it("is empty without published reviews", async () => {
    expect(await getPublishedReviews(6)).toEqual({ summary: { count: 0, average: null }, reviews: [] });
  });

  it("shows only published reviews, newest first, and never who ordered", async () => {
    const old = await published(5);
    const waitingOrder = addOrder();
    await requestReviewForOrder(waitingOrder.id, "handed_over");
    await submitReview({ token: tokenFromLastMail(), rating: 1, body: "Nog niet gemodereerd", displayName: "Wachtend" });
    const fresh = await published(3);

    const { summary, reviews } = await getPublishedReviews(6);
    expect(summary).toEqual({ count: 2, average: 4 });
    expect(reviews.map((review) => review.id)).toEqual([fresh.id, old.id]);
    expect(Object.keys(reviews[0]).sort()).toEqual(["body", "createdAt", "displayName", "id", "rating", "reply"]);
  });

  it("limits the list but averages over everything published", async () => {
    for (const rating of [5, 4, 3, 5, 4, 2, 5]) await published(rating);
    const { summary, reviews } = await getPublishedReviews(3);
    expect(reviews).toHaveLength(3);
    expect(summary).toEqual({ count: 7, average: 4 });
  });

  it("includes negative reviews in the average and the list", async () => {
    await published(5);
    await published(1);
    const { summary, reviews } = await getPublishedReviews(6);
    expect(summary.average).toBe(3);
    expect(reviews.some((review) => review.rating === 1)).toBe(true);
  });

  it("drops a review that was taken down", async () => {
    const review = await published(2);
    await moderateReview(review.id, { action: "reject", reason: "offensive" }, "Maarten");
    expect((await getPublishedReviews(6)).summary.count).toBe(0);
  });

  it("shows our reply", async () => {
    const review = await published(4);
    await moderateReview(review.id, { action: "reply", reply: "Dank je!" }, "Maarten");
    expect((await getPublishedReviews(6)).reviews[0].reply).toBe("Dank je!");
  });
});
