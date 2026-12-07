import { connection } from "next/server";
import { Suspense } from "react";
import Button from "@/components/design/Button";
import SectionHeader from "@/components/design/SectionHeader";
import { StarRating } from "@/components/design/StarRating";
import { fill } from "@/core/locale/fill";
import { getLocale, getMessages } from "@/core/locale/server";
import { getPublishedReviews } from "@/core/modules/reviews/service";
import type { PublicReview } from "@/core/modules/reviews/types";
import { formatDay } from "@/core/utils/format";
import { HOME_REVIEW_COUNT, REVIEW_URL } from "@/data/reviews";
import Seasonal from "@/components/functional/seasonal/Seasonal";
import ReviewCarousel from "./ReviewCarousel";
import ReviewPolicy from "./ReviewPolicy";
import ReviewText from "./ReviewText";

const numberFormat = (locale: string) =>
  new Intl.NumberFormat(locale === "en" ? "en-GB" : "nl-BE", {
    maximumFractionDigits: 1,
  });

async function ReviewCard({ review }: { review: PublicReview }) {
  const [{ reviews: m }, locale] = await Promise.all([
    getMessages(),
    getLocale(),
  ]);
  return (
    // Own text color: the section's color can change with the season (white in the Christmas edition).
    <article className="flex flex-col gap-3 rounded-3xl bg-white p-6 text-text-primary">
      <StarRating
        rating={review.rating}
        label={fill(m.starsLabel, { rating: review.rating })}
      />
      <ReviewText
        body={review.body}
        reply={review.reply}
        m={{ reply: m.reply, more: m.more, less: m.less }}
        meta={
          <p className="text-sm text-text-muted">
            <span className="font-label font-bold text-medium-green">
              {review.displayName}
            </span>{" "}
            · {m.verified} · {formatDay(review.createdAt.slice(0, 10), locale)}
          </p>
        }
      />
    </article>
  );
}

/* From the database, behind a Suspense boundary like the collection. No reviews yet: the whole section stays away. */
async function LiveReviews() {
  await connection();
  const [{ reviews: m }, locale] = await Promise.all([
    getMessages(),
    getLocale(),
  ]);
  const { summary, reviews } = await getPublishedReviews(
    HOME_REVIEW_COUNT,
  ).catch((error) => {
    console.error(
      "[home] reviews unavailable:",
      error instanceof Error ? error.message : error,
    );
    return { summary: { count: 0, average: null }, reviews: [] };
  });
  if (summary.count === 0 || summary.average === null) return null;
  const average = numberFormat(locale).format(summary.average);
  return (
    // In the Christmas edition the section makes room for its decoration: lights on top, snow and a tree at the bottom.
    <section
      id="reviews"
      className="relative isolate mx-auto w-full max-w-[1440px] overflow-hidden bg-page section-x section-y christmas:pt-28 christmas:pb-44 md:christmas:pt-36 md:christmas:pb-56"
      aria-labelledby="reviews-title"
    >
      <Seasonal slot="reviewsDecor" />
      <div className="relative z-10 flex flex-col items-center gap-8">
        <SectionHeader tag={m.tag} title={m.title} titleId="reviews-title" animate={false} />
        <div className="flex flex-wrap items-center justify-center gap-3 text-center">
          <StarRating rating={summary.average} label={fill(m.starsLabel, { rating: average })} />
          <p className="font-label text-lg font-bold text-medium-green">{fill(m.average, { rating: average })}</p>
          <p className="text-text-muted">{summary.count === 1 ? m.countOne : fill(m.count, { count: summary.count })}</p>
        </div>
        <ReviewCarousel
          m={m.carousel}
          items={reviews.map((review) => ({ id: review.id, card: <ReviewCard review={review} /> }))}
        />
        <Button href={REVIEW_URL} variant="secondary">
          {m.write}
        </Button>
        <ReviewPolicy folded />
      </div>
    </section>
  );
}

/* "What customers say": the latest published reviews in a carousel, with the average, and the review policy folded underneath. */
export default function ReviewsSection() {
  return (
    <Suspense fallback={null}>
      <LiveReviews />
    </Suspense>
  );
}
