"use client";

import { useState } from "react";
import { Star } from "./StarRating";

type StarRatingInputProps = {
  value: number | null;
  onChange: (rating: number) => void;
  /** Group label, e.g. "Je score". */
  label: string;
  /** Spoken text per star, e.g. (3) => "3 van 5 sterren". */
  starLabel: (count: number) => string;
  invalid?: boolean;
};

/*
 * 1–5 stars as a radio group: arrow keys move between them, like any radio group, and hovering previews the choice.
 * Big enough to tap on a phone.
 */
export default function StarRatingInput({ value, onChange, label, starLabel, invalid = false }: StarRatingInputProps) {
  const [hovered, setHovered] = useState<number | null>(null);
  const shown = hovered ?? value ?? 0;
  return (
    <fieldset className="flex flex-col gap-2" aria-invalid={invalid || undefined}>
      <legend className="mb-2 font-label text-base font-semibold text-medium-green">{label}</legend>
      <div className="flex gap-1" onMouseLeave={() => setHovered(null)}>
        {[1, 2, 3, 4, 5].map((count) => (
          <label
            key={count}
            className="cursor-pointer rounded-full p-1 has-[input:focus-visible]:ring-3 has-[input:focus-visible]:ring-accent-highlights"
            onMouseEnter={() => setHovered(count)}
          >
            <input
              type="radio"
              name="rating"
              value={count}
              checked={value === count}
              onChange={() => onChange(count)}
              className="sr-only"
              aria-label={starLabel(count)}
            />
            <Star className={`size-10 transition-colors ${count <= shown ? "text-accent-highlights" : "text-medium-green/20"}`} />
          </label>
        ))}
      </div>
    </fieldset>
  );
}
