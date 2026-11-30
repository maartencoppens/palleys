// The hero carousel (components/functional/shop/home/HeroCarousel.tsx): per pet the customer's photo and a photo of
// their finished Palley, shown in this order and then on to the next pet. Square WebP, 640×640, cropped around the pet.
// Their alt texts are in core/locale/messages → hero.flow.pets, in the same order.
export const HERO_PETS = [1, 2, 3, 4, 5, 6, 7].map((number) => ({
  photo: `/images/hero-flow/pet-${number}-photo.webp`,
  palley: `/images/hero-flow/pet-${number}-palley.webp`,
}));
