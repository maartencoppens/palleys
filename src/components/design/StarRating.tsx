/*
 * Five stars, filled up to the rating (halves for an average like 4.5). Decorative: pass the spoken text as `label`.
 * `onDark` makes the empty stars visible on a green background; `tone="green"` fills them green, for coloured cards
 * where the orange would be too faint.
 */
export function StarRating({
  rating,
  label,
  size = "default",
  onDark = false,
  tone = "orange",
}: {
  rating: number;
  label: string;
  size?: "default" | "small" | "large";
  onDark?: boolean;
  tone?: "orange" | "green";
}) {
  const box = size === "small" ? "size-4" : size === "large" ? "size-7" : "size-5";
  return (
    <span className={`inline-flex items-center gap-0.5 ${tone === "green" ? "text-medium-green" : "text-accent-highlights"}`} role="img" aria-label={label}>
      {[1, 2, 3, 4, 5].map((position) => {
        const fill = Math.max(0, Math.min(1, rating - (position - 1)));
        return (
          <span key={position} className={`relative ${box}`} aria-hidden>
            <Star className={`absolute inset-0 ${box} ${onDark ? "text-off-white/25" : "text-medium-green/20"}`} />
            {fill > 0 && (
              <span className="absolute inset-0 overflow-hidden" style={{ width: `${fill * 100}%` }}>
                <Star className={box} />
              </span>
            )}
          </span>
        );
      })}
    </span>
  );
}

export function Star({ className }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 20 20" fill="currentColor" aria-hidden>
      <path d="M10 1.6l2.6 5.3 5.8.8-4.2 4.1 1 5.8L10 14.9l-5.2 2.7 1-5.8L1.6 7.7l5.8-.8L10 1.6z" />
    </svg>
  );
}
