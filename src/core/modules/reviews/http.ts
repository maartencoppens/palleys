import "server-only";
import { NextResponse } from "next/server";
import { ZodError } from "zod";
import { UnauthorizedError } from "@/core/modules/auth/service";
import { RateLimitError } from "@/core/utils/rate-limit";
import { CrossOriginError } from "@/core/utils/request";
import { ReviewAccessError, ReviewActionError, ReviewAlreadySubmittedError, ReviewNotFoundError } from "./service";

/** Error mapping for the customer's review routes. Codes only: never whether an order exists. */
export function reviewsErrorResponse(error: unknown, context: string) {
  if (error instanceof ZodError) {
    const fields = [...new Set(error.issues.map((issue) => String(issue.path[0] ?? "")))].filter(Boolean);
    return NextResponse.json({ error: "invalid_input", fields }, { status: 400 });
  }
  if (error instanceof ReviewAccessError) return NextResponse.json({ error: "link" }, { status: 401 });
  if (error instanceof ReviewAlreadySubmittedError) return NextResponse.json({ error: "submitted" }, { status: 409 });
  if (error instanceof RateLimitError) {
    return NextResponse.json({ error: "rate_limited" }, { status: 429, headers: { "Retry-After": String(error.retryAfterSeconds) } });
  }
  if (error instanceof CrossOriginError) return NextResponse.json({ error: "forbidden" }, { status: 403 });
  console.error(`${context} failed:`, error instanceof Error ? error.message : error);
  return NextResponse.json({ error: "internal_error" }, { status: 500 });
}

/** The same for the backoffice. Messages meant for the admin are shown as they are. */
export function adminReviewsErrorResponse(error: unknown) {
  if (error instanceof UnauthorizedError) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (error instanceof ZodError) return NextResponse.json({ error: error.issues[0]?.message ?? "Ongeldige invoer" }, { status: 400 });
  if (error instanceof ReviewNotFoundError) return NextResponse.json({ error: "Niet gevonden" }, { status: 404 });
  if (error instanceof ReviewActionError) return NextResponse.json({ error: error.message }, { status: 409 });
  console.error("[reviews]", error);
  return NextResponse.json({ error: "Internal error" }, { status: 500 });
}
