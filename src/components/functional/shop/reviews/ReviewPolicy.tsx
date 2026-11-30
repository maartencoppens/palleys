import { getMessages } from "@/core/locale/server";

/*
 * How reviews are collected and checked (the review policy the law asks for next to the reviews). Folded by default
 * under the reviews, open on the review page. LEGAL-REVIEW: the texts are in core/locale/messages → reviews.policy.
 */
export default async function ReviewPolicy({ folded = false, onDark = false }: { folded?: boolean; onDark?: boolean }) {
  const { reviews: m } = await getMessages();
  const list = (
    <ul className="list-disc pl-6">
      {m.policy.items.map((item) => (
        <li key={item}>{item}</li>
      ))}
    </ul>
  );
  if (!folded) {
    return (
      <section aria-labelledby="review-policy-title">
        <h2 id="review-policy-title">{m.policy.title}</h2>
        {list}
      </section>
    );
  }
  return (
    <details className={`w-full max-w-[760px] text-sm leading-[1.6] ${onDark ? "text-off-white/85" : "text-text-primary"}`}>
      <summary
        className={`cursor-pointer text-center font-label font-semibold underline underline-offset-4 ${onDark ? "text-off-white hover:text-accent-highlights" : "text-medium-green"}`}
      >
        {m.policy.title}
      </summary>
      <div className="mt-3">{list}</div>
    </details>
  );
}
