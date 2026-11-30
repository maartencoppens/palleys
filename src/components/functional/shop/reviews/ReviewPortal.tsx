"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import axios from "axios";
import Button from "@/components/design/Button";
import StarRatingInput from "@/components/design/StarRatingInput";
import { Input, Label, Textarea } from "@/components/design/form";
import { useMessages } from "@/core/locale/client";
import { fill } from "@/core/locale/fill";
import { postReview, postReviewForm } from "@/core/modules/reviews/api";
import { REVIEW_LIMITS } from "@/data/reviews";
import ReviewLookup from "./ReviewLookup";

type State =
  | { kind: "loading" }
  // No link (someone came via "Write a review") or one that no longer works: ask for a link with the order number.
  | { kind: "lookup"; expired: boolean }
  | { kind: "submitted"; firstName: string }
  | { kind: "form"; token: string; firstName: string; orderNumber: string; suggestedName: string }
  | { kind: "done"; firstName: string };

const card = "flex flex-col gap-4 rounded-3xl bg-white p-6 md:rounded-[32px] md:p-10";

/*
 * The page behind the link in the review mail. The token sits in the fragment (#t=...), which never reaches a server
 * log or a Referer header; it's taken out of the address bar right away and kept in memory for sending. Opened without
 * a link, it asks for one with the order number and e-mail address.
 */
export default function ReviewPortal() {
  const { reviews } = useMessages();
  const m = reviews.form;
  const [state, setState] = useState<State>({ kind: "loading" });
  const opened = useRef<string | null>(null);

  useEffect(() => {
    const openLink = () => {
      const token = new URLSearchParams(window.location.hash.slice(1)).get("t");
      if (!token) {
        // Already opened (React's strict mode runs this twice in development): keep what's on screen.
        if (opened.current === null) setState({ kind: "lookup", expired: false });
        return;
      }
      if (opened.current === token) return;
      opened.current = token;
      window.history.replaceState(null, "", window.location.pathname + window.location.search);
      setState({ kind: "loading" });
      postReviewForm(token)
        .then((view) =>
          setState(view.state === "submitted" ? { kind: "submitted", firstName: view.firstName } : { kind: "form", token, ...view }),
        )
        .catch(() => setState({ kind: "lookup", expired: true }));
    };
    openLink();
    // A link opened while the page is already open only changes the fragment.
    window.addEventListener("hashchange", openLink);
    return () => window.removeEventListener("hashchange", openLink);
  }, []);

  switch (state.kind) {
    case "loading":
      return <div className="h-64 animate-pulse rounded-3xl bg-white" role="status" aria-label={m.loading} />;
    case "lookup":
      return <ReviewLookup expired={state.expired} />;
    case "submitted":
      return (
        <section className={card}>
          <h2>{m.alreadyTitle}</h2>
          <p>{m.alreadyText}</p>
        </section>
      );
    case "done":
      return (
        <section className={card} role="status">
          <h2>{fill(m.doneTitle, { name: state.firstName })}</h2>
          <p>{m.doneText}</p>
        </section>
      );
    case "form":
      return (
        <ReviewForm
          {...state}
          onDone={() => setState({ kind: "done", firstName: state.firstName })}
          onSubmitted={() => setState({ kind: "submitted", firstName: state.firstName })}
          onInvalid={() => setState({ kind: "lookup", expired: true })}
        />
      );
  }
}

function ReviewForm({
  token,
  firstName,
  orderNumber,
  suggestedName,
  onDone,
  onSubmitted,
  onInvalid,
}: {
  token: string;
  firstName: string;
  orderNumber: string;
  suggestedName: string;
  onDone: () => void;
  onSubmitted: () => void;
  onInvalid: () => void;
}) {
  const m = useMessages().reviews.form;
  const [rating, setRating] = useState<number | null>(null);
  const [body, setBody] = useState("");
  const [displayName, setDisplayName] = useState(suggestedName);
  const [problem, setProblem] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const min = REVIEW_LIMITS.body.min;

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!rating) return setProblem(m.ratingRequired);
    if (body.trim().length < min) return setProblem(fill(m.bodyTooShort, { min }));
    if (!displayName.trim()) return setProblem(m.nameRequired);
    setProblem(null);
    setSending(true);
    try {
      await postReview({ token, rating, body: body.trim(), displayName: displayName.trim() });
      onDone();
    } catch (error) {
      const code = axios.isAxiosError<{ error?: string }>(error) ? error.response?.data?.error : null;
      if (code === "submitted") return onSubmitted();
      if (code === "link") return onInvalid();
      setProblem(m.error);
    } finally {
      setSending(false);
    }
  }

  return (
    <form onSubmit={submit} className={card} noValidate>
      <div className="flex flex-col gap-1">
        <h2>{fill(m.title, { name: firstName })}</h2>
        <p className="text-text-muted">{fill(m.intro, { number: orderNumber })}</p>
      </div>

      <StarRatingInput
        value={rating}
        onChange={setRating}
        label={m.ratingLabel}
        starLabel={(count) => fill(m.star, { count })}
        invalid={problem === m.ratingRequired}
      />

      <div className="flex flex-col gap-2">
        <Label htmlFor="review-body">{m.bodyLabel}</Label>
        <Textarea
          id="review-body"
          rows={6}
          value={body}
          maxLength={REVIEW_LIMITS.body.max}
          onChange={(event) => setBody(event.target.value)}
          aria-describedby="review-body-hint"
        />
        <p id="review-body-hint" className="text-sm text-text-muted">
          {fill(m.bodyHint, { min })} ({body.trim().length}/{REVIEW_LIMITS.body.max})
        </p>
      </div>

      <div className="flex flex-col gap-2">
        <Label htmlFor="review-name">{m.nameLabel}</Label>
        <Input
          id="review-name"
          value={displayName}
          maxLength={REVIEW_LIMITS.displayName}
          autoComplete="off"
          onChange={(event) => setDisplayName(event.target.value)}
          aria-describedby="review-name-hint"
        />
        <p id="review-name-hint" className="text-sm text-text-muted">
          {m.nameHint}
        </p>
      </div>

      <p className="text-sm text-text-muted">{m.notice}</p>
      {problem && (
        <p role="alert" className="text-sm text-[#a3341a]">
          {problem}
        </p>
      )}
      <Button type="submit" variant="primary" loading={sending} loadingText={m.submitting} className="self-start">
        {m.submit}
      </Button>
    </form>
  );
}
