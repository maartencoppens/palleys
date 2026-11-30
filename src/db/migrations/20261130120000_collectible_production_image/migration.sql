-- Second photo of a collectible: a real printed copy, shown when hovering the shop card. Additive: existing rows get none.
ALTER TABLE "Collectible" ADD COLUMN "productionImageKey" TEXT;
