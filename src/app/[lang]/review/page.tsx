import type { Metadata } from "next";
import LegalPage from "@/components/functional/shop/legal/LegalPage";
import ReviewPolicy from "@/components/functional/shop/reviews/ReviewPolicy";
import ReviewPortal from "@/components/functional/shop/reviews/ReviewPortal";
import { getMessages, metadataLocale } from "@/core/locale/server";
import { pageMetadata } from "@/core/seo/metadata";
import { REVIEW_URL } from "@/data/reviews";

export async function generateMetadata({ params }: PageProps<"/[lang]/review">): Promise<Metadata> {
  const { locale, messages } = await metadataLocale(params);
  const m = messages.meta.review;
  return {
    ...pageMetadata({ locale, path: REVIEW_URL, title: m.title, description: m.description }),
    // Only reachable through the personal link in the review mail.
    robots: { index: false, follow: false },
    referrer: "no-referrer",
  };
}

export default async function ReviewPage() {
  const { reviews: m } = await getMessages();
  return (
    <LegalPage eyebrow={m.page.eyebrow} title={m.page.title} intro={m.page.intro}>
      <ReviewPortal />
      <ReviewPolicy />
    </LegalPage>
  );
}
