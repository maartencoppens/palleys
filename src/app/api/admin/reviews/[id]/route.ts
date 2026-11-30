import { NextResponse } from "next/server";
import { z } from "zod";
import { requireAdmin } from "@/core/modules/auth/service";
import { moderateReview } from "@/core/modules/reviews/service";
import { reviewModerationSchema } from "@/core/modules/reviews/types";
import { adminReviewsErrorResponse } from "@/core/modules/reviews/http";

const paramsSchema = z.object({ id: z.uuid() });

// Publish, refuse (with a reason from the review policy) or reply to a review.
export async function PATCH(request: Request, ctx: RouteContext<"/api/admin/reviews/[id]">) {
  try {
    const session = await requireAdmin();
    const { id } = paramsSchema.parse(await ctx.params);
    const input = reviewModerationSchema.parse(await request.json().catch(() => null));
    return NextResponse.json(await moderateReview(id, input, session.user.name));
  } catch (error) {
    return adminReviewsErrorResponse(error);
  }
}
