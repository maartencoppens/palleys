import { NextResponse } from "next/server";
import { z, ZodError } from "zod";
import { requireAdmin, UnauthorizedError } from "@/core/modules/auth/service";
import {
  claimPoseWork,
  PreviewConflictError,
  PreviewNotFoundError,
  releasePoseWork,
} from "@/core/modules/previews/service";
import { poseWorkClaimSchema } from "@/core/modules/previews/types";

const paramsSchema = z.object({ id: z.uuid() });

function errorResponse(error: unknown) {
  if (error instanceof UnauthorizedError) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (error instanceof ZodError) return NextResponse.json({ error: "Invalid input" }, { status: 400 });
  if (error instanceof PreviewNotFoundError) return NextResponse.json({ error: "Not found" }, { status: 404 });
  if (error instanceof PreviewConflictError) return NextResponse.json({ error: error.message }, { status: 409 });
  console.error(error);
  return NextResponse.json({ error: "Internal error" }, { status: 500 });
}

// "Ik ben bezig met de pose": a notice for colleagues, optionally taking it over from one of them.
export async function POST(request: Request, ctx: RouteContext<"/api/admin/previews/[id]/pose-work">) {
  try {
    const session = await requireAdmin();
    const { id } = paramsSchema.parse(await ctx.params);
    const input = poseWorkClaimSchema.parse(await request.json().catch(() => ({})));
    return NextResponse.json(await claimPoseWork(id, session.user.name, input));
  } catch (error) {
    return errorResponse(error);
  }
}

// Done with the pose (or not working on it after all).
export async function DELETE(_request: Request, ctx: RouteContext<"/api/admin/previews/[id]/pose-work">) {
  try {
    await requireAdmin();
    const { id } = paramsSchema.parse(await ctx.params);
    return NextResponse.json(await releasePoseWork(id));
  } catch (error) {
    return errorResponse(error);
  }
}
