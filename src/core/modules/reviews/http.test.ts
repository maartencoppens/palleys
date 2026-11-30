import { describe, expect, it, vi } from "vitest";
import { z } from "zod";

/* Error mapping of the review routes: codes for the customer (never whether an order exists), messages for the team. */

vi.mock("server-only", () => ({}));
vi.mock("@/core/modules/auth/service", () => ({ UnauthorizedError: class UnauthorizedError extends Error {} }));
vi.mock("@/core/utils/rate-limit", () => ({
  RateLimitError: class RateLimitError extends Error {
    constructor(public readonly retryAfterSeconds: number) {
      super("Too many requests");
    }
  },
}));
vi.mock("@/core/modules/reviews/service", () => ({
  ReviewAccessError: class ReviewAccessError extends Error {},
  ReviewAlreadySubmittedError: class ReviewAlreadySubmittedError extends Error {},
  ReviewNotFoundError: class ReviewNotFoundError extends Error {},
  ReviewActionError: class ReviewActionError extends Error {},
}));

const { adminReviewsErrorResponse, reviewsErrorResponse } = await import("./http");
const { ReviewAccessError, ReviewActionError, ReviewAlreadySubmittedError, ReviewNotFoundError } = await import("./service");
const { RateLimitError } = await import("@/core/utils/rate-limit");
const { UnauthorizedError } = await import("@/core/modules/auth/service");
const { CrossOriginError } = await import("@/core/utils/request");

const body = async (response: Response) => ({ status: response.status, json: await response.json() });

describe("reviewsErrorResponse (customer)", () => {
  it("names the invalid fields, not their values", async () => {
    const error = z.object({ rating: z.number(), body: z.string() }).safeParse({ rating: "x", body: 1 }).error!;
    expect(await body(reviewsErrorResponse(error, "test"))).toEqual({ status: 400, json: { error: "invalid_input", fields: ["rating", "body"] } });
  });

  it("maps every known error to its own code", async () => {
    expect(await body(reviewsErrorResponse(new ReviewAccessError(), "test"))).toEqual({ status: 401, json: { error: "link" } });
    expect(await body(reviewsErrorResponse(new ReviewAlreadySubmittedError(), "test"))).toEqual({ status: 409, json: { error: "submitted" } });
    expect(await body(reviewsErrorResponse(new CrossOriginError(), "test"))).toEqual({ status: 403, json: { error: "forbidden" } });
  });

  it("tells when to try again after a rate limit", async () => {
    const response = reviewsErrorResponse(new (RateLimitError as unknown as new (s: number) => Error)(42), "test");
    expect(response.status).toBe(429);
    expect(response.headers.get("Retry-After")).toBe("42");
    expect(await response.json()).toEqual({ error: "rate_limited" });
  });

  it("hides anything else behind a generic error and logs it", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await body(reviewsErrorResponse(new Error("secret detail"), "Review submit"))).toEqual({ status: 500, json: { error: "internal_error" } });
    expect(log).toHaveBeenCalledWith("Review submit failed:", "secret detail");
  });
});

describe("adminReviewsErrorResponse (backoffice)", () => {
  it("maps auth, validation, missing and refused steps", async () => {
    expect(await body(adminReviewsErrorResponse(new UnauthorizedError()))).toEqual({ status: 401, json: { error: "Unauthorized" } });
    expect(await body(adminReviewsErrorResponse(new ReviewNotFoundError()))).toEqual({ status: 404, json: { error: "Niet gevonden" } });
    expect(await body(adminReviewsErrorResponse(new ReviewActionError("Deze stap kan niet")))).toEqual({
      status: 409,
      json: { error: "Deze stap kan niet" },
    });
    const zod = z.object({ reason: z.enum(["spam"]) }).safeParse({ reason: "x" }).error!;
    expect((await body(adminReviewsErrorResponse(zod))).status).toBe(400);
  });

  it("returns 500 for the rest", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect((await body(adminReviewsErrorResponse(new Error("boom")))).status).toBe(500);
  });
});
