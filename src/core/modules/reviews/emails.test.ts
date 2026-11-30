import { describe, expect, it } from "vitest";
import { MESSAGES } from "@/core/locale/messages";
import { COMPANY } from "@/data/company";
import { REVIEW_LINK_VALID_DAYS } from "@/data/reviews";
import { buildReviewRequestMail } from "./emails";

const LINK = "https://palleys.test/review#t=abc123";
const order = { number: "PLY1042", firstName: "Lotte", locale: "nl" };

describe("buildReviewRequestMail", () => {
  it("writes Dutch with the order number and name", () => {
    const mail = buildReviewRequestMail(order, LINK);
    expect(mail.subject).toBe("Hoe bevalt je Palley? (bestelling PLY1042)");
    expect(mail.html).toContain('lang="nl"');
    expect(mail.html).toContain("Hoe bevalt je Palley, Lotte?");
    expect(mail.text).toContain(`${MESSAGES.nl.reviewEmail.button}: ${LINK}`);
  });

  it("writes English for an English order", () => {
    const mail = buildReviewRequestMail({ ...order, locale: "en" }, "https://palleys.test/en/review#t=abc");
    expect(mail.subject).toBe("How do you like your Palley? (order PLY1042)");
    expect(mail.html).toContain('lang="en"');
    expect(mail.text).toContain("Write a review: https://palleys.test/en/review#t=abc");
  });

  it("falls back to Dutch for a language we don't have", () => {
    expect(buildReviewRequestMail({ ...order, locale: "fr" }, LINK).html).toContain('lang="nl"');
  });

  it("says how long the link works", () => {
    const mail = buildReviewRequestMail(order, LINK);
    expect(mail.text).toContain(`${REVIEW_LINK_VALID_DAYS} dagen`);
    expect(mail.html).toContain(`${REVIEW_LINK_VALID_DAYS} dagen`);
  });

  it("puts the link in the button", () => {
    expect(buildReviewRequestMail(order, LINK).html).toContain(`href="${LINK}"`);
  });

  it("escapes everything the customer typed", () => {
    const mail = buildReviewRequestMail({ ...order, firstName: '<script>alert("x")</script>' }, LINK);
    expect(mail.html).not.toContain("<script>");
    expect(mail.html).toContain("&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;");
  });

  it("escapes the link, so it can't break out of the attribute", () => {
    const mail = buildReviewRequestMail(order, 'https://palleys.test/review#t=a"onclick="x');
    expect(mail.html).toContain('href="https://palleys.test/review#t=a&quot;onclick=&quot;x"');
  });

  it("ends with the company details, the default ones or those from the settings", () => {
    expect(buildReviewRequestMail(order, LINK).text).toContain(COMPANY.legalName);
    const company = { legalName: "Palleys Test", address: "Teststraat 1, 9000 Gent", email: "test@palleys.test" };
    const mail = buildReviewRequestMail(order, LINK, { company });
    expect(mail.html).toContain("Teststraat 1, 9000 Gent");
    expect(mail.text).toContain("test@palleys.test");
  });

  it("has the same paragraphs in the plain text as in the HTML", () => {
    const mail = buildReviewRequestMail(order, LINK);
    const m = MESSAGES.nl.reviewEmail;
    for (const line of [m.footer, m.button]) {
      expect(mail.text).toContain(line);
      expect(mail.html).toContain(line);
    }
  });
});
