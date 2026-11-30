"use client";

import { useState, type KeyboardEvent } from "react";
import { useMessages } from "@/core/locale/client";
import { fill } from "@/core/locale/fill";
import { MAX_LINE_QUANTITY } from "@/data/pricing";

type QuantityStepperProps = {
  quantity: number;
  onChange: (quantity: number) => void;
  disabled?: boolean;
  /** Names the product for screen readers, e.g. "Palley · Hond". */
  label: string;
  size?: "default" | "small";
  /** Highest choice, only where less is available (e.g. what can still be returned). The cart has no limit. */
  max?: number;
};

const sizes = {
  default: { wrapper: "h-10", button: "size-10 text-xl", value: "min-w-8 text-base" },
  small: { wrapper: "h-8", button: "size-8 text-lg", value: "min-w-6 text-sm" },
} as const;

/*
 * − 2 + pill for copies of the same Palley, styled like an unselected chip (ChoiceChips). It stops at 1:
 * removing the Palley is the separate "Verwijder" action, so a mistap never empties the cart.
 *
 * The number itself can be typed too (handy for 25 copies). What's typed is only sent on Enter or when the field
 * loses focus, not per keystroke; anything that isn't a whole number ≥ 1 falls back to the current quantity.
 */
export default function QuantityStepper({
  quantity,
  onChange,
  disabled = false,
  label,
  size = "default",
  max,
}: QuantityStepperProps) {
  const styles = sizes[size];
  const { quantity: m } = useMessages().cart;
  const highest = max ?? MAX_LINE_QUANTITY;
  // What's in the field while typing; null = not editing, show the quantity.
  const [draft, setDraft] = useState<string | null>(null);
  const shown = draft ?? String(quantity);

  function commit() {
    if (draft === null) return;
    setDraft(null);
    const typed = Number.parseInt(draft, 10);
    if (!Number.isFinite(typed) || typed < 1) return;
    const next = Math.min(typed, highest);
    if (next !== quantity) onChange(next);
  }

  function handleKey(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === "Enter") event.currentTarget.blur();
    if (event.key === "Escape") {
      setDraft(null);
      event.currentTarget.blur();
    }
  }
  const buttonClassName = `grid shrink-0 place-items-center rounded-full font-label leading-none font-bold text-medium-green transition-colors hover:bg-light-green/40 disabled:cursor-not-allowed disabled:opacity-35 disabled:hover:bg-transparent ${styles.button}`;

  return (
    <div
      role="group"
      aria-label={fill(m.label, { name: label })}
      className={`inline-flex items-center rounded-pill border-[1.5px] border-medium-green bg-white ${styles.wrapper}`}
    >
      <button
        type="button"
        onClick={() => onChange(quantity - 1)}
        disabled={disabled || quantity <= 1}
        className={buttonClassName}
        aria-label={m.less}
      >
        −
      </button>
      <input
        type="text"
        inputMode="numeric"
        pattern="[0-9]*"
        value={shown}
        onChange={(event) => setDraft(event.target.value.replace(/\D/g, "").slice(0, String(highest).length))}
        onFocus={(event) => event.target.select()}
        onBlur={commit}
        onKeyDown={handleKey}
        disabled={disabled}
        aria-label={fill(m.label, { name: label })}
        style={{ width: `${Math.max(shown.length, 1) + 1}ch` }}
        className={`rounded-md bg-transparent text-center font-label font-extrabold text-text-primary tabular-nums outline-none focus-visible:ring-2 focus-visible:ring-accent-highlights disabled:opacity-60 ${styles.value}`}
      />
      <button
        type="button"
        onClick={() => onChange(quantity + 1)}
        disabled={disabled || quantity >= highest}
        className={buttonClassName}
        aria-label={m.more}
      >
        +
      </button>
    </div>
  );
}
