import Link from "next/link";
import { z } from "zod";
import { requireAdminPage } from "@/core/modules/auth/service";
import { countPendingReviews, listReviewsForAdmin } from "@/core/modules/reviews/service";
import { REVIEW_STATUS_LABELS } from "@/core/modules/reviews/status";
import type { ReviewStatus } from "@/core/modules/reviews/types";
import { ReviewModerationCard } from "@/components/functional/admin/reviews/ReviewModerationCard";

export const instant = false;

const h1 = "font-display text-[clamp(2rem,1.4rem+1.8vw,3rem)] leading-[1.22] font-medium text-medium-green";
const empty = "mt-4 rounded-3xl border-2 border-dashed border-medium-green/25 px-6 py-8 text-center text-base text-text-muted";
const TABS: ReviewStatus[] = ["PENDING", "PUBLISHED", "REJECTED"];
const querySchema = z.object({ status: z.enum(["PENDING", "PUBLISHED", "REJECTED"]).catch("PENDING") });

/*
 * Customer reviews: new ones wait here until someone publishes them. Refusing needs a reason from the review policy
 * (data/reviews.ts); a negative review that breaks none of them goes online too.
 */
export default async function AdminCustomerReviewsPage({ searchParams }: PageProps<"/admin/customer-reviews">) {
  await requireAdminPage();
  const { status } = querySchema.parse(await searchParams);
  const [reviews, pending] = await Promise.all([listReviewsForAdmin(status), countPendingReviews()]);

  return (
    <main>
      <h1 className={h1}>Klantreviews</h1>
      <p className="mt-2 max-w-[720px] text-sm text-text-muted">
        Klanten krijgen één mail met een link zodra hun order opgehaald, overhandigd of (bij een pakje) als toegekomen gemarkeerd is
        op Productie. Publiceer elke echte review, ook kritische. Weigeren kan alleen om een reden uit het reviewbeleid.
      </p>
      <nav aria-label="Status" className="mt-6 flex flex-wrap gap-4 font-label text-base font-bold">
        {TABS.map((tab) => (
          <Link
            key={tab}
            href={`/admin/customer-reviews?status=${tab}`}
            aria-current={status === tab ? "page" : undefined}
            className={status === tab ? "text-orange underline underline-offset-4" : "text-medium-green hover:text-orange"}
          >
            {REVIEW_STATUS_LABELS[tab]}
            {tab === "PENDING" && pending > 0 ? ` (${pending})` : ""}
          </Link>
        ))}
      </nav>
      {reviews.length === 0 ? (
        <p className={empty}>Geen reviews met deze status.</p>
      ) : (
        <div className="mt-6 grid gap-4 xl:grid-cols-2">
          {reviews.map((review) => (
            <ReviewModerationCard key={review.id} review={review} />
          ))}
        </div>
      )}
    </main>
  );
}
