"use client";

import Image from "next/image";
import { useState } from "react";

type SwapImageProps = {
  src: string;
  alt: string;
  /** Second photo; without it this is a plain image. */
  swapSrc?: string | null;
  swapAlt?: string;
  /** Screen-reader label of the toggle on touch screens, e.g. "Toon het echte beeldje van Milo". */
  toggleLabel?: string;
  sizes: string;
  className?: string;
};

/*
 * A photo that turns into a second one. With a mouse it swaps while the surrounding `group/card` is hovered (or its
 * link has keyboard focus); Tailwind only applies hover on devices that can hover, so touch screens never get stuck
 * halfway. Those get a round toggle in the corner instead: a tap swaps, a second tap goes back. It sits above the
 * card's cover link, so tapping it doesn't open the product.
 *
 * Both photos stay mounted and crossfade, so the second one is already loaded when the swap happens.
 */
export default function SwapImage({ src, alt, swapSrc, swapAlt = "", toggleLabel, sizes, className = "" }: SwapImageProps) {
  const [swapped, setSwapped] = useState(false);

  if (!swapSrc) return <Image className={className} src={src} alt={alt} fill sizes={sizes} />;

  const fade = "transition-opacity duration-300 motion-reduce:transition-none";
  const hovered = "group-hover/card:opacity-100 group-has-[a:focus-visible]/card:opacity-100";
  return (
    <>
      <Image
        className={`${className} ${fade} ${swapped ? "opacity-0" : `opacity-100 group-hover/card:opacity-0 group-has-[a:focus-visible]/card:opacity-0`}`}
        src={src}
        alt={swapped ? "" : alt}
        fill
        sizes={sizes}
      />
      <Image
        className={`${className} ${fade} ${swapped ? "opacity-100" : `opacity-0 ${hovered}`}`}
        src={swapSrc}
        alt={swapped ? swapAlt : ""}
        fill
        sizes={sizes}
      />
      <button
        type="button"
        onClick={() => setSwapped((current) => !current)}
        aria-pressed={swapped}
        aria-label={toggleLabel}
        className={`absolute right-0 bottom-0 z-20 grid size-10 place-items-center rounded-full shadow-[0_2px_8px_rgb(0_0_0/0.15)] transition-colors [@media(hover:hover)]:hidden ${
          swapped ? "bg-medium-green text-off-white" : "bg-background-default text-medium-green"
        }`}
      >
        <svg className="size-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
          <path d="M14.5 4h-5L7.5 6.5H4.5a2 2 0 0 0-2 2V18a2 2 0 0 0 2 2h15a2 2 0 0 0 2-2V8.5a2 2 0 0 0-2-2h-3L14.5 4Z" />
          <circle cx="12" cy="13" r="3.5" />
        </svg>
      </button>
    </>
  );
}
