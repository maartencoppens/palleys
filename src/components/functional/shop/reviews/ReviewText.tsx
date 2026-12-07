"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";

type ReviewTextProps = {
  body: string;
  reply: string | null;
  /** The name and date line, between the review and our reply. */
  meta: ReactNode;
  m: { reply: string; more: string; less: string };
};

/*
 * The text of a review card, folded: the review shows at most five lines and our reply three, so no card in the
 * carousel gets taller than that and the controls underneath stay put. "Read more" only appears when something is
 * actually cut off, and unfolds both; only then does the card (and the row with it) grow.
 */
export default function ReviewText({ body, reply, meta, m }: ReviewTextProps) {
  const bodyRef = useRef<HTMLParagraphElement>(null);
  const replyRef = useRef<HTMLParagraphElement>(null);
  const [expanded, setExpanded] = useState(false);
  const [cut, setCut] = useState(false);

  // Measured on the folded text, and again when the card changes width.
  useEffect(() => {
    const elements = [bodyRef.current, replyRef.current].filter((element) => element !== null);
    const measure = () => setCut(elements.some((element) => element.scrollHeight > element.clientHeight + 1));
    const observer = new ResizeObserver(measure);
    elements.forEach((element) => observer.observe(element));
    return () => observer.disconnect();
  }, []);

  return (
    <>
      <p
        ref={bodyRef}
        className={`text-base leading-[1.6] whitespace-pre-line text-text-primary ${expanded ? "" : "line-clamp-5"}`}
      >
        {body}
      </p>
      {(cut || expanded) && (
        <button
          type="button"
          onClick={() => setExpanded((open) => !open)}
          aria-expanded={expanded}
          className="-mt-1 self-start font-label text-sm font-bold text-medium-green underline underline-offset-4 hover:text-medium-green-hover"
        >
          {expanded ? m.less : m.more}
        </button>
      )}
      {meta}
      {reply && (
        <div className="rounded-2xl bg-off-white p-4 text-sm leading-[1.5]">
          <p className="font-label font-bold text-medium-green">{m.reply}</p>
          <p ref={replyRef} className={`whitespace-pre-line ${expanded ? "" : "line-clamp-3"}`}>
            {reply}
          </p>
        </div>
      )}
    </>
  );
}
