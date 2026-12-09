import { NextResponse } from "next/server";
import { z, ZodError } from "zod";
import { requireAdmin, UnauthorizedError } from "@/core/modules/auth/service";
import { InvalidTransitionError } from "@/core/modules/previews/status";
import { approvePoseViews, PreviewConflictError, PreviewNotFoundError } from "@/core/modules/previews/service";
import { MeshyError } from "@/core/networking/external/meshy-client";
import { MAX_MESHY_VIEWS, MIN_MESHY_VIEWS } from "@/data/pipeline";

const paramsSchema = z.object({ id: z.uuid() });
// The order counts: the first view is the front.
const bodySchema = z.object({ candidateIds: z.array(z.uuid()).min(MIN_MESHY_VIEWS).max(MAX_MESHY_VIEWS) });

// Approves several poses as views of the same pose: Meshy makes one 3D model from all of them (multi-image-to-3D).
export async function POST(request: Request, ctx: RouteContext<"/api/admin/previews/[id]/pose-candidates/views">) {
  try {
    const session = await requireAdmin();
    const { id } = paramsSchema.parse(await ctx.params);
    const { candidateIds } = bodySchema.parse(await request.json().catch(() => null));
    return NextResponse.json(await approvePoseViews(id, candidateIds, session.user.name));
  } catch (error) {
    if (error instanceof UnauthorizedError) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    if (error instanceof ZodError) return NextResponse.json({ error: "Invalid input" }, { status: 400 });
    if (error instanceof PreviewNotFoundError) return NextResponse.json({ error: "Not found" }, { status: 404 });
    if (error instanceof PreviewConflictError) return NextResponse.json({ error: error.message }, { status: 409 });
    if (error instanceof InvalidTransitionError) {
      return NextResponse.json({ error: `Een pose goedkeuren kan niet in status ${error.from}` }, { status: 409 });
    }
    if (error instanceof MeshyError) return NextResponse.json({ error: error.message }, { status: 502 });
    console.error(error);
    return NextResponse.json({ error: "Internal error" }, { status: 500 });
  }
}
