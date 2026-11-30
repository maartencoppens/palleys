"use client";

import { useState, type ComponentProps, type FormEvent } from "react";
import axios from "axios";
import Button from "@/components/design/Button";
import { Input, Label } from "@/components/design/form";
import { useLocale, useMessages } from "@/core/locale/client";
import { postReviewLookup } from "@/core/modules/reviews/api";
import { normalizeOrderNumber } from "@/core/modules/returns/utils";
import { isOrderRef } from "@/core/utils/naming";
import { FIELD_LIMITS } from "@/data/checkout";
import { errorClassName, hintClassName, inputClassName, labelClassName } from "../returns/styles";

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

type Field = "orderNumber" | "email";

/*
 * "Write a review" without the mail: order number + e-mail address, and the personal link goes to that address. The
 * answer is always the same neutral sentence, so nobody learns whether an order exists or whose it is.
 */
export default function ReviewLookup({ expired = false }: { expired?: boolean }) {
  const m = useMessages().reviews.lookup;
  const locale = useLocale();
  const [values, setValues] = useState({ orderNumber: "", email: "" });
  const [errors, setErrors] = useState<Set<Field>>(new Set());
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [sent, setSent] = useState(false);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (submitting) return;
    const found = new Set<Field>();
    if (!isOrderRef(normalizeOrderNumber(values.orderNumber))) found.add("orderNumber");
    if (!EMAIL_PATTERN.test(values.email.trim())) found.add("email");
    setErrors(found);
    setSubmitError(null);
    if (found.size > 0) {
      document.getElementById(`review-${[...found][0]}`)?.focus();
      return;
    }
    setSubmitting(true);
    try {
      await postReviewLookup({ ...values, locale });
      setSent(true);
    } catch (error) {
      const code = axios.isAxiosError<{ error?: string }>(error) ? error.response?.data?.error : null;
      setSubmitError(code === "rate_limited" ? m.errors.rateLimited : m.errors.generic);
    } finally {
      setSubmitting(false);
    }
  }

  if (sent) {
    return (
      <section role="status" className="flex flex-col items-start gap-3 rounded-3xl bg-white p-6 md:p-8">
        <h2 className="mt-0!">{m.title}</h2>
        <p className="font-semibold">{m.sent}</p>
        <p className="text-base">{m.sentHint}</p>
        <Button variant="secondary" onClick={() => setSent(false)}>
          {m.again}
        </Button>
      </section>
    );
  }

  const field = (name: Field, label: string, hint: string, props: ComponentProps<typeof Input>) => (
    <div className="flex flex-col gap-2">
      <Label htmlFor={`review-${name}`} className={labelClassName}>
        {label}
      </Label>
      <Input
        id={`review-${name}`}
        value={values[name]}
        onChange={(event) => setValues((current) => ({ ...current, [name]: event.target.value }))}
        aria-invalid={errors.has(name) || undefined}
        aria-describedby={`review-${name}-hint${errors.has(name) ? ` review-${name}-error` : ""}`}
        className={inputClassName}
        {...props}
      />
      <p id={`review-${name}-hint`} className={hintClassName}>
        {hint}
      </p>
      {errors.has(name) && (
        <p id={`review-${name}-error`} className={errorClassName}>
          {m.errors[name]}
        </p>
      )}
    </div>
  );

  return (
    <section aria-labelledby="review-lookup-title" className="flex flex-col gap-4 rounded-3xl bg-white p-6 md:p-8">
      {expired && (
        <p role="alert" className="rounded-2xl bg-light-yellow p-4 text-base">
          {m.expired}
        </p>
      )}
      <h2 id="review-lookup-title" className="mt-0!">
        {m.title}
      </h2>
      <p className="text-base">{m.intro}</p>
      <form onSubmit={submit} noValidate className="flex flex-col gap-5">
        {field("orderNumber", m.orderNumber, m.orderNumberHint, { autoComplete: "off", maxLength: 40, spellCheck: false })}
        {field("email", m.email, m.emailHint, { type: "email", autoComplete: "email", maxLength: FIELD_LIMITS.email })}
        {submitError && (
          <p role="alert" className={errorClassName}>
            {submitError}
          </p>
        )}
        <Button type="submit" variant="primary" loading={submitting} loadingText={m.sending} className="self-start">
          {m.submit}
        </Button>
      </form>
    </section>
  );
}
