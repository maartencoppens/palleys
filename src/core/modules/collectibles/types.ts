import { z } from "zod";
import { COLLECTIBLE_LIMITS } from "@/data/collectibles";
import { MAX_PRODUCT_PRICE_CENTS } from "@/data/pricing";
import { MAX_PRINT_FILE_BYTES } from "@/data/uploads";
import { animalOptionSchema } from "@/core/modules/animals/types";
import { MAX_ANIMAL_PROMPT_LENGTH, MAX_PROMPT_LENGTH } from "@/data/prompts";
import { isCollectibleImageKey, isCollectibleModelKey } from "./utils";
import type { ModelMeta } from "@/core/modules/print-prep/model-meta";
import type { PreviewStatus } from "@/db/generated/enums";
import { collectibleTranslationsSchema, missingTranslations, type CollectibleTranslations } from "./translations";

export { TRANSLATED_LOCALES, missingTranslations, type CollectibleTranslation, type CollectibleTranslations, type TranslatedLocale } from "./translations";

const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .nullish()
    .transform((value) => value || null);

export const collectibleInputSchema = z
  .object({
    name: z.string().trim().min(1).max(COLLECTIBLE_LIMITS.name),
    description: optionalText(COLLECTIBLE_LIMITS.description),
    tag: optionalText(COLLECTIBLE_LIMITS.tag),
    priceCents: z.number().int().min(100).max(MAX_PRODUCT_PRICE_CENTS),
    imageKey: z.string().refine(isCollectibleImageKey).nullable(),
    // Photo of a real printed copy, shown on hover. Left out = stays as it is.
    productionImageKey: z.string().refine(isCollectibleImageKey).nullable().optional(),
    // Left out = the model stays as it is (the edit page picks it among the versions).
    modelKey: z.string().refine(isCollectibleModelKey).nullable().optional(),
    modelFileName: z.string().trim().max(200).nullable().optional(),
    animalCode: animalOptionSchema.shape.code.nullable().default(null),
    published: z.boolean(),
    soldOut: z.boolean(),
    // Finished copies on the shelf; null = not counted, everything is printed to order.
    stock: z.number().int().min(0).max(COLLECTIBLE_LIMITS.stock).nullable().default(null),
    sortOrder: z.number().int().min(0).max(9999),
    translations: collectibleTranslationsSchema.default({}),
  })
  .refine((value) => !value.published || missingTranslations(value).length === 0, {
    path: ["translations"],
    message: "Vul ook de Engelse teksten in voor je dit product op de website zet",
  })
  .refine((value) => !value.published || value.imageKey !== null, {
    path: ["imageKey"],
    message: "Voeg een foto toe voor je dit product op de website zet",
  })
  .refine((value) => !value.published || value.animalCode !== null, {
    path: ["animalCode"],
    message: "Kies het dier voor je dit product op de website zet",
  });

export type CollectibleInput = z.infer<typeof collectibleInputSchema>;

/** What a visitor sees. */
export type CollectibleView = {
  id: string;
  slug: string;
  name: string;
  description: string | null;
  tag: string | null;
  priceCents: number;
  imageUrl: string | null;
  /** Photo of a real printed copy (productiebeeldje), shown on hover / tap; null when there is none. */
  productionImageUrl: string | null;
  soldOut: boolean;
  /** Finished copies ready to send; null when the stock isn't counted. */
  stock: number | null;
};

export type AdminCollectible = CollectibleView & {
  number: number;
  animalCode: string | null;
  /** COL-007-HOND, null while no animal is chosen. */
  collectibleId: string | null;
  modelKey: string | null;
  modelFileName: string | null;
  /** The backoffice order whose preview made this model, if any. */
  sourcePreviewId: string | null;
  translations: CollectibleTranslations;
  /** Texts still missing in another language, as "en.name". */
  missingTranslations: string[];
  imageKey: string | null;
  productionImageKey: string | null;
  published: boolean;
  sortOrder: number;
  archivedAt: string | null;
  orderedQuantity: number;
  /** A model is being generated for it (a preview that hasn't given a version yet). */
  generating: boolean;
  /** Any order line points at it: deleting for good keeps those lines, without the link. */
  hasOrders: boolean;
};

/** One version of a collectible's 3D model. */
export type CollectibleModelVersion = {
  id: string;
  fileName: string | null;
  meta: ModelMeta | null;
  createdBy: string | null;
  createdAt: string;
  /** The preview it was generated from, for its pose and viewer; null for an upload. */
  previewId: string | null;
  poseUrl: string | null;
  /** The version orders use now. */
  active: boolean;
};

/** A model still being made for a collectible. */
export type CollectibleGeneration = { previewId: string; status: PreviewStatus; createdAt: string; poseUrl: string | null };

export const modelUploadSchema = z.object({ size: z.number().int().positive().max(MAX_PRINT_FILE_BYTES) });

/**
 * A new collectible's model: the animal whose prompt it started from (null = the general prompt, e.g. a lion), and the
 * prompt as the admin left it.
 */
export const generateCollectibleSchema = z.object({
  /** An existing collectible to make a new model version for; left out = a new collectible. */
  collectibleId: z.uuid().optional(),
  animalType: animalOptionSchema.shape.code.nullable(),
  prompt: z.string().trim().min(1).max(MAX_PROMPT_LENGTH + MAX_ANIMAL_PROMPT_LENGTH),
});

export type GenerateCollectibleInput = z.infer<typeof generateCollectibleSchema>;
