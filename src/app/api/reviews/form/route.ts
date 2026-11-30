import { NextResponse } from "next/server";
import { openReviewForm } from "@/core/modules/reviews/service";
import { reviewFormRequestSchema } from "@/core/modules/reviews/types";
import { reviewsErrorResponse } from "@/core/modules/reviews/http";
import { assertRateLimit } from "@/core/utils/rate-limit";
import { assertSameOrigin } from "@/core/utils/request";

// The review page opens: the token from the mail link (#t=...) → who is reviewing which order.
export async function POST(request: Request) {
  try {
    assertSameOrigin(request);
    await assertRateLimit("reviews", request.headers);
    const { token } = reviewFormRequestSchema.parse(await request.json().catch(() => null));
    return NextResponse.json(await openReviewForm(token), { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return reviewsErrorResponse(error, "Review form");
  }
}
