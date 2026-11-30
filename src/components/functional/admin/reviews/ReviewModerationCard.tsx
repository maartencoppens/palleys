"use client";

import Link from "next/link";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { Badge } from "@/components/design/Badge";
import Button from "@/components/design/Button";
import { StarRating } from "@/components/design/StarRating";
import { Textarea } from "@/components/design/form";
import { patchReview } from "@/core/modules/reviews/api";
import type { AdminReview, ReviewModerationInput } from "@/core/modules/reviews/types";
import { getApiErrorMessage } from "@/core/networking/api";
import { formatDateTime } from "@/core/utils/format";
import { REVIEW_LIMITS, REVIEW_REJECT_REASON_KEYS, REVIEW_REJECT_REASONS, type ReviewRejectReason } from "@/data/reviews";

const selectClassName =
  "h-11 rounded-[15px] bg-off-white-dark px-4 font-label text-sm font-semibold text-medium-green outline-none focus-visible:ring-3 focus-visible:ring-accent-highlights";

/* One review with what the team can do with it: publish, refuse with a reason from the policy, reply. */
export function ReviewModerationCard({ review }: { review: AdminReview }) {
  const router = useRouter();
  const [reason, setReason] = useState<ReviewRejectReason>(REVIEW_REJECT_REASON_KEYS[0]);
  const [reply, setReply] = useState(review.reply ?? "");
  const [busy, setBusy] = useState<ReviewModerationInput["action"] | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function act(input: ReviewModerationInput) {
    setBusy(input.action);
    setError(null);
    try {
      await patchReview(review.id, input);
      router.refresh();
    } catch (e) {
      setError(getApiErrorMessage(e));
    } finally {
      setBusy(null);
    }
  }

  return (
    <article className="flex flex-col gap-4 rounded-3xl bg-white p-6">
      <header className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <StarRating rating={review.rating} label={`${review.rating} van 5 sterren`} />
        <span className="font-label font-bold text-medium-green">{review.displayName}</span>
        <span className="text-sm text-text-muted">
          <Link href={`/admin/orders/${review.order.id}`} className="underline underline-offset-2">
            {review.order.number}
          </Link>{" "}
          · {review.order.customerName} · {review.locale.toUpperCase()} · {formatDateTime(review.createdAt)}
        </span>
      </header>

      <p className="whitespace-pre-line text-base leading-[1.6]">{review.body}</p>

      {review.status !== "PENDING" && (
        <p className="text-xs text-text-muted">
          {review.status === "PUBLISHED" ? "Gepubliceerd" : `Geweigerd: ${review.rejectReason ? REVIEW_REJECT_REASONS[review.rejectReason] : "—"}`}
          {review.moderatedBy && ` door ${review.moderatedBy}`}
          {review.moderatedAt && `, ${formatDateTime(review.moderatedAt)}`}
        </p>
      )}

      <div className="flex flex-wrap items-center gap-3">
        {review.status !== "PUBLISHED" && (
          <Button variant="primary" loading={busy === "publish"} disabled={busy !== null} onClick={() => act({ action: "publish" })}>
            Publiceren
          </Button>
        )}
        {review.status !== "REJECTED" && (
          <>
            <label className="sr-only" htmlFor={`reason-${review.id}`}>
              Reden om te weigeren
            </label>
            <select
              id={`reason-${review.id}`}
              value={reason}
              onChange={(event) => setReason(event.target.value as ReviewRejectReason)}
              className={selectClassName}
            >
              {REVIEW_REJECT_REASON_KEYS.map((key) => (
                <option key={key} value={key}>
                  {REVIEW_REJECT_REASONS[key]}
                </option>
              ))}
            </select>
            <Button variant="secondary" loading={busy === "reject"} disabled={busy !== null} onClick={() => act({ action: "reject", reason })}>
              {review.status === "PUBLISHED" ? "Offline halen" : "Weigeren"}
            </Button>
          </>
        )}
      </div>

      {review.status !== "REJECTED" && (
        <div className="flex flex-col gap-2">
          <label htmlFor={`reply-${review.id}`} className="font-label text-sm font-semibold text-text-muted">
            Openbare reactie van Palleys (optioneel){review.repliedBy ? ` · laatst door ${review.repliedBy}` : ""}
          </label>
          <Textarea
            id={`reply-${review.id}`}
            rows={3}
            value={reply}
            maxLength={REVIEW_LIMITS.reply}
            onChange={(event) => setReply(event.target.value)}
          />
          <Button
            variant="secondary"
            className="self-start"
            loading={busy === "reply"}
            disabled={busy !== null || reply.trim() === (review.reply ?? "")}
            onClick={() => act({ action: "reply", reply })}
          >
            {reply.trim() ? "Reactie opslaan" : "Reactie verwijderen"}
          </Button>
        </div>
      )}

      {review.status === "PENDING" && <Badge tone="waiting">Nog niet zichtbaar op de website</Badge>}
      {error && (
        <p role="alert" className="text-sm text-[#a3341a]">
          {error}
        </p>
      )}
    </article>
  );
}
