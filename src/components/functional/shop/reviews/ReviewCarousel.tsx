"use client";

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type FocusEvent,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import type { Messages } from "@/core/locale/messages";
import { fill } from "@/core/locale/fill";
import { prefersReducedMotion } from "@/core/utils/gsap";

/** Reviews take a while to read, so they move on slower than the hero photos. */
const STEP_DURATION = 6000;

const subscribeToReducedMotion = (onChange: () => void) => {
  const query = window.matchMedia("(prefers-reduced-motion: reduce)");
  query.addEventListener("change", onChange);
  return () => query.removeEventListener("change", onChange);
};

type ReviewCarouselProps = {
  items: { id: string; card: ReactNode }[];
  m: Messages["reviews"]["carousel"];
};

/*
 * The latest reviews in one row instead of a grid. Every card is as tall as its own text, the row as the tallest
 * (folded, see ReviewText) card, so the controls underneath stay put while it moves on: one card (with the next peeking in) on phones, two on tablets, three
 * from 1280px. A plain scroll-snap row, so swiping and sideways trackpad scrolling just work; the arrows, the dots (one
 * per position the row can stop at) and the arrow keys scroll it too. Like the hero carousel it moves on by itself and
 * pauses while hovered or focused, or while a review is unfolded; every move restarts the timer, so it never jumps right after a swipe. At the end it
 * goes back to the start. With "reduce motion" it doesn't play on its own and jumps instead of gliding.
 */
export default function ReviewCarousel({ items, m }: ReviewCarouselProps) {
  const track = useRef<HTMLUListElement>(null);
  const [active, setActive] = useState(0);
  const [positions, setPositions] = useState(items.length);
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const reducedMotion = useSyncExternalStore(subscribeToReducedMotion, prefersReducedMotion, () => false);
  const playing = !reducedMotion && !hovered && !focused && positions > 1;

  /** Where card `index` starts in the row, and how far one card plus the gap is. */
  const offsets = useCallback(() => {
    const cards = track.current ? [...track.current.children] as HTMLElement[] : [];
    return cards.map((card) => card.offsetLeft - (cards[0]?.offsetLeft ?? 0));
  }, []);

  /** The stop the row is at or nearest to. */
  const stopOf = useCallback(
    (row: HTMLElement, stops: number) => {
      // At the very end the last stop counts, even if it doesn't line up with a card.
      if (row.scrollLeft >= row.scrollWidth - row.clientWidth - 2) return { stop: stops - 1 };
      const list = offsets().slice(0, stops);
      let nearest = 0;
      list.forEach((offset, index) => {
        if (Math.abs(offset - row.scrollLeft) < Math.abs(list[nearest] - row.scrollLeft)) nearest = index;
      });
      return { stop: nearest };
    },
    [offsets],
  );

  // How many positions the row can stop at: with three cards in view, the last stop shows cards 8, 9 and 10.
  // Measured again when the row or a card changes size (another screen width, the fonts arriving).
  useEffect(() => {
    const row = track.current;
    if (!row) return;
    const measure = () => {
      const maxScroll = row.scrollWidth - row.clientWidth;
      const stops = offsets().filter((offset) => offset <= maxScroll + 2).length;
      const count = Math.max(1, stops);
      const { stop } = stopOf(row, count);
      setPositions(count);
      setActive(stop);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(row);
    for (const card of row.children) observer.observe(card);
    return () => observer.disconnect();
  }, [offsets, stopOf, items.length]);

  const onScroll = () => {
    const row = track.current;
    if (!row) return;
    setActive(stopOf(row, positions).stop);
  };

  const goTo = useCallback(
    (index: number) => {
      const row = track.current;
      if (!row) return;
      const target = (index + positions) % positions;
      row.scrollTo({ left: offsets()[target] ?? 0, behavior: reducedMotion ? "auto" : "smooth" });
    },
    [offsets, positions, reducedMotion],
  );

  useEffect(() => {
    if (!playing) return;
    // Someone reading an unfolded review ("Read more"): wait. A tap doesn't focus the button on every phone.
    let timer: ReturnType<typeof setTimeout>;
    const tick = () => {
      if (track.current?.querySelector('[aria-expanded="true"]')) timer = setTimeout(tick, STEP_DURATION);
      else goTo(active + 1);
    };
    timer = setTimeout(tick, STEP_DURATION);
    return () => clearTimeout(timer);
  }, [playing, active, goTo]);

  const onBlur = (event: FocusEvent<HTMLElement>) => {
    if (!event.currentTarget.contains(event.relatedTarget)) setFocused(false);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (event.key !== "ArrowRight" && event.key !== "ArrowLeft") return;
    event.preventDefault();
    goTo(active + (event.key === "ArrowRight" ? 1 : -1));
  };

  const arrow =
    "grid size-11 shrink-0 place-items-center rounded-full bg-white text-medium-green shadow-sm transition-colors hover:bg-medium-green hover:text-off-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-medium-green";

  return (
    <section
      aria-roledescription="carousel"
      aria-label={m.label}
      onPointerEnter={(event) => event.pointerType === "mouse" && setHovered(true)}
      onPointerLeave={() => setHovered(false)}
      onFocus={() => setFocused(true)}
      onBlur={onBlur}
      onKeyDown={onKeyDown}
      className="flex w-full flex-col items-center gap-6"
    >
      <ul
        ref={track}
        onScroll={onScroll}
        className="relative flex w-full items-start snap-x snap-mandatory gap-6 overflow-x-auto overscroll-x-contain [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
      >
        {items.map((item, index) => (
          <li
            key={item.id}
            aria-roledescription="slide"
            aria-label={fill(m.slide, { current: index + 1, total: items.length })}
            className="w-[85%] shrink-0 snap-start md:w-[calc((100%-24px)/2)] xl:w-[calc((100%-48px)/3)]"
          >
            {item.card}
          </li>
        ))}
      </ul>

      {positions > 1 && (
        <div className="flex items-center gap-3">
          <button type="button" onClick={() => goTo(active - 1)} aria-label={m.previous} className={arrow}>
            <svg viewBox="0 0 24 24" className="size-5" fill="none" stroke="currentColor" strokeWidth="2.5" aria-hidden>
              <path d="M15 5l-7 7 7 7" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </button>
          <div className="flex items-center gap-1">
            {Array.from({ length: positions }, (_, index) => (
              <button
                key={index}
                type="button"
                onClick={() => goTo(index)}
                aria-label={fill(m.goTo, { number: index + 1 })}
                aria-current={index === active ? "step" : undefined}
                className="group grid h-8 place-items-center px-1"
              >
                <span
                  className={`block h-2.5 rounded-pill transition-all duration-300 ${
                    index === active ? "w-7 bg-medium-green" : "w-2.5 bg-medium-green/25 group-hover:bg-medium-green/50"
                  }`}
                />
              </button>
            ))}
          </div>
          <button type="button" onClick={() => goTo(active + 1)} aria-label={m.next} className={arrow}>
            <svg viewBox="0 0 24 24" className="size-5" fill="none" stroke="currentColor" strokeWidth="2.5" aria-hidden>
              <path d="M9 5l7 7-7 7" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </button>
        </div>
      )}
    </section>
  );
}
