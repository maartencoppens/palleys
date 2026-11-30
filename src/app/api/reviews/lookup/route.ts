import { after, NextResponse } from "next/server";
import { requestReviewLink } from "@/core/modules/reviews/service";
import { reviewLookupSchema } from "@/core/modules/reviews/types";
import { reviewsErrorResponse } from "@/core/modules/reviews/http";
import { assertRateLimit } from "@/core/utils/rate-limit";
import { assertSameOrigin } from "@/core/utils/request";

// Order number + e-mail → the review link by mail. Always the same answer, sent before the lookup even runs.
export async function POST(request: Request) {
  try {
    assertSameOrigin(request);
    await assertRateLimit("reviewLookup", request.headers);
    const input = reviewLookupSchema.parse(await request.json().catch(() => null));
    after(() => requestReviewLink(input).catch((error) => console.error("[reviews] lookup failed:", error instanceof Error ? error.message : error)));
    return NextResponse.json({ ok: true }, { status: 202 });
  } catch (error) {
    return reviewsErrorResponse(error, "Review lookup");
  }
}
