import { NextResponse } from "next/server";
import { submitReview } from "@/core/modules/reviews/service";
import { reviewSubmitSchema } from "@/core/modules/reviews/types";
import { reviewsErrorResponse } from "@/core/modules/reviews/http";
import { assertRateLimit } from "@/core/utils/rate-limit";
import { assertSameOrigin } from "@/core/utils/request";

// A customer sends their review. It waits for moderation before it shows anywhere.
export async function POST(request: Request) {
  try {
    assertSameOrigin(request);
    await assertRateLimit("reviews", request.headers);
    const input = reviewSubmitSchema.parse(await request.json().catch(() => null));
    return NextResponse.json(await submitReview(input), { status: 201 });
  } catch (error) {
    return reviewsErrorResponse(error, "Review submit");
  }
}
