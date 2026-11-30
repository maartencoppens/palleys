import { toLocale } from "@/core/locale/config";
import { fill } from "@/core/locale/fill";
import { MESSAGES } from "@/core/locale/messages";
import { escapeHtml } from "@/core/modules/orders/emails";
import { COMPANY } from "@/data/company";
import { REVIEW_LINK_VALID_DAYS } from "@/data/reviews";

export type ReviewMailOrder = { number: string; firstName: string; locale: string };

/** "How do you like your Palley?": once per order, with the personal link to the review page. Pure, like the order mails. */
export function buildReviewRequestMail(
  order: ReviewMailOrder,
  link: string,
  { company = COMPANY }: { company?: Pick<typeof COMPANY, "legalName" | "address" | "email"> } = {},
) {
  const locale = toLocale(order.locale);
  const m = MESSAGES[locale].reviewEmail;
  const values = { number: order.number, name: order.firstName, days: REVIEW_LINK_VALID_DAYS };
  const subject = fill(m.subject, values);
  const title = fill(m.title, values);
  const text = fill(m.text, values);
  const valid = fill(m.valid, values);
  const html = `<!doctype html>
<html lang="${locale}"><body style="font-family:Arial,sans-serif;color:#1f2d24;max-width:560px;margin:0 auto;padding:24px">
  <h1 style="font-size:22px">${escapeHtml(title)}</h1>
  <p>${escapeHtml(text)}</p>
  <p style="margin:28px 0"><a href="${escapeHtml(link)}" style="background:#075847;color:#fff;padding:12px 22px;border-radius:999px;text-decoration:none;font-weight:bold">${escapeHtml(m.button)}</a></p>
  <p style="font-size:13px;color:#555">${escapeHtml(valid)}</p>
  <p>${escapeHtml(m.footer)}</p>
  <hr style="border:none;border-top:1px solid #ddd">
  <p style="font-size:12px;color:#666">${escapeHtml(company.legalName)} · ${escapeHtml(company.address)}<br>${escapeHtml(company.email)}</p>
</body></html>`;
  const plain = [title, "", text, "", `${m.button}: ${link}`, "", valid, "", m.footer, "", [company.legalName, company.address, company.email].join(" · ")].join("\n");
  return { subject, html, text: plain };
}
