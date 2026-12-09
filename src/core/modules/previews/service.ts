import "server-only";
import { randomUUID } from "node:crypto";
import sharp from "sharp";
import { prisma, PreviewStatus } from "@/db/client";
import { findAnimalByCode } from "@/core/modules/animals/utils";
import {
  createDownloadUrl,
  createUploadUrl,
  deleteObject,
  getObject,
  putObject,
  objectExists,
} from "@/core/networking/external/storage-client";
import { generatePose as geminiGeneratePose } from "@/core/networking/external/gemini-client";
import {
  assertValidWebhookToken,
  createImageTo3dTask,
  createMultiImageTo3dTask,
  downloadModel,
  getMeshyTask,
  getModelFileUrls,
  isFinishedStatus,
  type MeshyImage,
  type MeshyTaskType,
} from "@/core/networking/external/meshy-client";
import {
  assertTransition,
  canTransition,
  InvalidTransitionError,
  statusesThatCanTransitionTo,
} from "./status";
import {
  mimeTypeForKey,
  modelKeys,
  poseImageKey,
  paidOrderNumber,
  PRINT_NAME_SELECT,
  printBaseName,
  toErrorMessage,
  unpaidExpiry,
  isPhotoKeyOf,
  photoKey,
  posePrompt,
  modelUploadKey,
  isModelUploadKeyOf,
} from "./utils";
import { InvalidModelZipError, readModelZip, type ModelZipContents } from "./model-zip";
import { attachPreviewModel } from "@/core/modules/collectibles/service";
import { getShopSettings } from "@/core/modules/settings/service";
import { activeQuantity } from "@/core/modules/orders/check-in";
import { startProductionForPreview } from "@/core/modules/orders/production";
import { OPEN_RETURN_STATUSES } from "@/core/modules/returns/status";
import type {
  AdminDashboard,
  AdminPreviewDetail,
  AdminPreviewListItem,
  CreateUploadInput,
  PrintDownload,
  PreviewActionResult,
  PhotoInput,
  ReviewListItem,
  MeshyProgress,
  PoseWork,
  PoseWorkClaimInput,
  StatusOverrideInput,
} from "./types";

import { MAX_PHOTOS_PER_PREVIEW, MAX_STORED_PHOTOS_PER_PREVIEW, PRINT_FILE_CONTENT_TYPE } from "@/data/uploads";

import { z } from "zod";
import { parsePreviewRef } from "@/core/utils/naming";
import { readModelMeta } from "@/core/modules/print-prep/model-meta";
import {
  MAX_MESHY_VIEWS,
  MAX_POSE_ATTEMPTS,
  MAX_UPLOADED_POSES,
  MESHY_VIEW_MAX_PX,
  MIN_MESHY_VIEWS,
} from "@/data/pipeline";
import { REVIEW_LIST_LIMIT, SEARCH_LIMIT } from "@/data/admin";
import { addonLabels } from "@/core/modules/addons/utils";

export class PreviewNotFoundError extends Error {}
export class PreviewConflictError extends Error {}

// Ruimt bestanden op die door een nieuw resultaat vervangen zijn.
// Mag de actie nooit laten mislukken: het nieuwe resultaat staat al in de database.
// Alle bestanden van één 3D-model: de GLB voor de viewer + de printbestanden.
type ModelFileKeys = {
  glbKey: string | null;
  objKey: string | null;
  mtlKey: string | null;
  textureKey: string | null;
};

const NO_MODEL: ModelFileKeys = {
  glbKey: null,
  objKey: null,
  mtlKey: null,
  textureKey: null,
};

// The pose is settled once the model is being made or there's an own model: then nobody works on the pose any more.
const NO_POSE_WORK = { poseWorkBy: null, poseWorkSince: null, poseWorkNote: null };

function modelKeyList(model: ModelFileKeys) {
  return [model.glbKey, model.objKey, model.mtlKey, model.textureKey];
}

async function deleteReplacedFiles(keys: (string | null)[]) {
  await Promise.all(
    keys
      .filter((key): key is string => Boolean(key))
      .map(async (key) => {
        try {
          await deleteObject(key);
        } catch (err) {
          console.error(`Could not delete ${key}:`, toErrorMessage(err));
        }
      }),
  );
}

// Maakt de preview aan met een rij per foto, en geeft per foto een signed
// upload-URL terug in dezelfde volgorde als de input.
export async function createPreview(input: CreateUploadInput) {
  const id = randomUUID();
  const expiresAt = unpaidExpiry();
  const photos = input.photos.map((photo) => ({
    key: photoKey(id, photo.contentType),
    contentType: photo.contentType,
  }));

  await prisma.preview.create({
    data: {
      id,
      expiresAt,
      photos: { create: photos.map((photo) => ({ key: photo.key })) },
    },
  });

  const uploadUrls = await Promise.all(
    photos.map((photo) => createUploadUrl(photo.key, photo.contentType)),
  );
  return { previewId: id, uploadUrls, expiresAt: expiresAt.toISOString() };
}

async function countPhotos(id: string) {
  const preview = await prisma.preview.findUnique({
    where: { id },
    select: { _count: { select: { photos: true } } },
  });
  if (!preview) throw new PreviewNotFoundError(id);
  return preview._count.photos;
}

const countPhotosInPrompt = (id: string) => prisma.previewPhoto.count({ where: { previewId: id, inPrompt: true } });

const TOO_MANY_PHOTOS = `Maximum ${MAX_STORED_PHOTOS_PER_PREVIEW} foto's per preview: haal eerst een foto weg die je niet meer nodig hebt`;

// Stap 1 van een upload door de admin: alleen een signed URL, nog geen rij.
// De rij komt pas in confirmPhotoUpload, als het bestand echt in R2 staat.
export async function createPhotoUpload(id: string, input: PhotoInput) {
  if ((await countPhotos(id)) >= MAX_STORED_PHOTOS_PER_PREVIEW) {
    throw new PreviewConflictError(TOO_MANY_PHOTOS);
  }
  const key = photoKey(id, input.contentType);
  const uploadUrl = await createUploadUrl(key, input.contentType);
  return { key, uploadUrl };
}

// Stap 2: de browser heeft geüpload, wij controleren en slaan de foto op. Een nieuwe foto gaat mee in de prompt zolang
// daar plaats is; anders staat hij klaar om aan te vinken.
export async function confirmPhotoUpload(
  id: string,
  key: string,
  adminName: string,
) {
  if (!isPhotoKeyOf(id, key)) throw new PreviewConflictError("Ongeldige key");

  if ((await countPhotos(id)) >= MAX_STORED_PHOTOS_PER_PREVIEW) {
    await deleteReplacedFiles([key]); // te veel: geüpload bestand opruimen
    throw new PreviewConflictError(TOO_MANY_PHOTOS);
  }
  if (!(await objectExists(key))) {
    throw new PreviewConflictError("Upload niet gevonden, probeer opnieuw");
  }

  const inPrompt = (await countPhotosInPrompt(id)) < MAX_PHOTOS_PER_PREVIEW;
  const photo = await prisma.previewPhoto.upsert({
    where: { key }, // twee keer bevestigen maakt geen tweede rij
    create: { previewId: id, key, uploadedBy: adminName, inPrompt },
    update: {},
  });
  return { photoId: photo.id, inPrompt: photo.inPrompt };
}

/**
 * Whether a photo goes along to Nano Banana for the next pose. Taking one out keeps it with the preview (the customer's
 * photo stays as it was sent); at least one always goes, and never more than MAX_PHOTOS_PER_PREVIEW.
 */
export async function setPhotoInPrompt(id: string, photoId: string, inPrompt: boolean) {
  const photo = await prisma.previewPhoto.findFirst({ where: { id: photoId, previewId: id }, select: { inPrompt: true } });
  if (!photo) throw new PreviewNotFoundError(photoId);
  if (photo.inPrompt === inPrompt) return { photoId, inPrompt };
  const count = await countPhotosInPrompt(id);
  if (inPrompt && count >= MAX_PHOTOS_PER_PREVIEW) {
    throw new PreviewConflictError(`Er gaan maximaal ${MAX_PHOTOS_PER_PREVIEW} foto's mee in de prompt: vink er eerst een uit`);
  }
  if (!inPrompt && count <= 1) {
    throw new PreviewConflictError("Er moet minstens één foto mee in de prompt");
  }
  await prisma.previewPhoto.update({ where: { id: photoId }, data: { inPrompt } });
  return { photoId, inPrompt };
}

// Alleen een foto die een admin zelf toevoegde (bv. de verkeerde gekozen). Een foto van de klant gaat niet weg: die haal
// je uit de prompt. Er blijft altijd minstens één foto in de prompt.
export async function deletePhoto(id: string, photoId: string) {
  const photo = await prisma.previewPhoto.findFirst({
    where: { id: photoId, previewId: id },
    select: { key: true, uploadedBy: true, inPrompt: true },
  });
  if (!photo) throw new PreviewNotFoundError(photoId);
  if (!photo.uploadedBy) {
    throw new PreviewConflictError("Een foto van de klant verwijder je niet: haal hem uit de prompt");
  }
  if (photo.inPrompt && (await countPhotosInPrompt(id)) <= 1) {
    throw new PreviewConflictError("Dit is de enige foto in de prompt. Zet eerst een andere aan.");
  }

  await prisma.previewPhoto.delete({ where: { id: photoId } });
  await deleteReplacedFiles([photo.key]);
  return { photoId };
}

// Noodknop: zet de status zonder state machine en logt wie, wanneer en waarom.
// Raakt verder niets aan (bestanden, Meshy-taak, ...): dat blijft zoals het is.
export async function overrideStatus(
  id: string,
  input: StatusOverrideInput,
  adminName: string,
) {
  const preview = await prisma.preview.findUnique({
    where: { id },
    select: { status: true, downloadedAt: true },
  });
  if (!preview) throw new PreviewNotFoundError(id);
  // Goedgekeurd and In Blender (Processed) are both APPROVED: what tells them apart is whether it was downloaded.
  const approved = input.status === PreviewStatus.APPROVED;
  const inBlender = approved && Boolean(input.inBlender);
  const wasInBlender = preview.status === PreviewStatus.APPROVED && preview.downloadedAt !== null;
  if (preview.status === input.status && (!approved || inBlender === wasInBlender)) {
    throw new PreviewConflictError("De preview staat al in deze stap");
  }

  await prisma.$transaction([
    prisma.preview.update({
      where: { id },
      data: {
        status: input.status,
        ...(approved && { downloadedAt: inBlender ? new Date() : null, downloadedBy: inBlender ? adminName : null }),
      },
    }),
    prisma.previewStatusChange.create({
      data: {
        previewId: id,
        fromStatus: preview.status,
        toStatus: input.status,
        reason: inBlender ? `In Blender (Processed): ${input.reason}` : input.reason,
        changedBy: adminName,
      },
    }),
  ]);
  return { previewId: id, status: input.status };
}

/**
 * Once the model is approved the pose is settled: the other attempts are made from the customer's photos and have no use
 * any more, so they go (rows and files). The chosen one stays until the retention removes it with the photos, and so do
 * the other views of the same pose when Meshy made the model from several (approved at the same moment as the front).
 */
async function deleteUnchosenPoses(id: string) {
  const { poseImageKey } = await prisma.preview.findUniqueOrThrow({ where: { id }, select: { poseImageKey: true } });
  const front = poseImageKey
    ? await prisma.poseCandidate.findFirst({ where: { previewId: id, key: poseImageKey }, select: { approvedAt: true } })
    : null;
  const views = front?.approvedAt?.getTime();
  // Filtered here, not in SQL: there NOT (approvedAt = …) skips the rows where approvedAt is null.
  const others = (
    await prisma.poseCandidate.findMany({ where: { previewId: id }, select: { id: true, key: true, approvedAt: true } })
  ).filter((candidate) => candidate.key !== poseImageKey && (views === undefined || candidate.approvedAt?.getTime() !== views));
  if (others.length === 0) return;
  await prisma.poseCandidate.deleteMany({ where: { id: { in: others.map((other) => other.id) } } });
  await deleteReplacedFiles(others.map((other) => other.key));
}

export async function approvePreview(id: string) {
  const preview = await prisma.preview.findUnique({
    where: { id },
    select: { status: true, animalType: true, forCollectible: true },
  });
  if (!preview) throw new PreviewNotFoundError();

  assertTransition(preview.status, PreviewStatus.APPROVED);
  // Het diersoort staat in de bestandsnaam van de print: eerst kiezen. Een collectible mag zonder (geen dier uit de lijst).
  if (!preview.animalType && !preview.forCollectible) {
    throw new PreviewConflictError("Choose an animal type before approving");
  }
  // Alleen updaten als de status sinds het lezen niet veranderd is.
  const { count } = await prisma.preview.updateMany({
    where: { id, status: preview.status },
    data: { status: PreviewStatus.APPROVED },
  });
  if (count === 0) {
    throw new InvalidTransitionError(preview.status, PreviewStatus.APPROVED);
  }
  await deleteUnchosenPoses(id);

  return { previewId: id, status: PreviewStatus.APPROVED };
}

// Mag in elke status: ook na goedkeuring kan een vergissing rechtgezet worden.
export async function setAnimalType(id: string, animalType: string) {
  const { catalog } = await getShopSettings();
  if (!findAnimalByCode(catalog.animals, animalType)) throw new PreviewConflictError("Dit dier staat niet in de lijst");
  const { count } = await prisma.preview.updateMany({
    where: { id },
    data: { animalType },
  });
  if (count === 0) throw new PreviewNotFoundError(id);
  return { previewId: id, animalType };
}

export class InvalidPoseImageError extends Error {}

const TOO_MANY_POSE_UPLOADS = `Maximum ${MAX_UPLOADED_POSES} eigen poses per preview`;

/**
 * A pose made elsewhere, uploaded by an admin: it joins the other attempts (PoseCandidate) and becomes the current pose,
 * as if it had just been generated. So the next step is approving one pose, never the 3D model by itself. Stored as PNG
 * (what Meshy reads best). Doesn't count towards MAX_POSE_ATTEMPTS: it costs no Gemini credits.
 *
 * On a manual order that isn't paid yet (UPLOADED) the pose waits: the payment moves the preview to POSE_READY instead
 * of PAID (markOrderPaid). A website upload can't get a pose this way: only an order an admin added.
 */
export async function uploadPose(id: string, image: Buffer, adminName: string): Promise<PreviewActionResult> {
  const preview = await prisma.preview.findUnique({
    where: { id },
    select: {
      status: true,
      forCollectible: true,
      _count: { select: { poseCandidates: { where: { source: "UPLOADED" } }, orderItems: { where: { order: { createdBy: { not: null } } } } } },
    },
  });
  if (!preview) throw new PreviewNotFoundError(id);
  const waitsForPayment = preview.status === PreviewStatus.UPLOADED && preview._count.orderItems > 0;
  const stays = preview.status === PreviewStatus.POSE_READY || waitsForPayment;
  if (!stays && !canTransition(preview.status, PreviewStatus.POSE_READY)) {
    throw new PreviewConflictError(
      preview.status === PreviewStatus.UPLOADED
        ? "Een pose uploaden kan pas als de preview betaald is"
        : "Dit model is al goedgekeurd of wordt gemaakt: de pose ligt vast",
    );
  }
  if (preview._count.poseCandidates >= MAX_UPLOADED_POSES) throw new PreviewConflictError(TOO_MANY_POSE_UPLOADS);

  let png: Buffer;
  try {
    png = await sharp(image).rotate().png().toBuffer();
  } catch {
    throw new InvalidPoseImageError();
  }
  const key = poseImageKey(id, "image/png");
  await putObject(key, png, "image/png");
  // The current model was made from another pose: it goes, like with a new generated pose. The earlier poses stay.
  const replaced = await prisma.preview.findUniqueOrThrow({ where: { id }, select: { glbKey: true, objKey: true, mtlKey: true, textureKey: true } });
  const saved = await prisma.$transaction(async (tx) => {
    const { count } = await tx.preview.updateMany({
      where: { id, status: preview.status },
      data: {
        status: stays ? preview.status : PreviewStatus.POSE_READY,
        poseImageKey: key,
        error: null,
        ...NO_MODEL,
        meshyTaskId: null,
      },
    });
    if (count === 0) return false;
    await tx.poseCandidate.create({ data: { previewId: id, key, source: "UPLOADED", createdBy: adminName } });
    return true;
  });
  if (!saved) {
    await deleteReplacedFiles([key]);
    throw new PreviewConflictError("Status is intussen gewijzigd");
  }
  await deleteReplacedFiles(modelKeyList(replaced));
  return { previewId: id, status: stays ? preview.status : PreviewStatus.POSE_READY };
}

/**
 * Where an admin's own 3D model takes a preview: MODEL_READY (reviewed and approved like Meshy's), or PRINT_READY when
 * it is already the print-ready zip from Blender. On a manual order that isn't paid yet (UPLOADED) the model waits, like
 * a pose: the payment moves the preview on (markOrderPaid). Throws what the admin should do otherwise.
 */
async function ownModelTarget(id: string, printReady: boolean) {
  const preview = await prisma.preview.findUnique({
    where: { id },
    select: {
      status: true,
      forCollectible: true,
      animalType: true,
      processedKey: true,
      glbKey: true,
      objKey: true,
      mtlKey: true,
      textureKey: true,
      _count: { select: { orderItems: { where: { order: { createdBy: { not: null } } } } } },
    },
  });
  if (!preview) throw new PreviewNotFoundError(id);
  const target = printReady ? PreviewStatus.PRINT_READY : PreviewStatus.MODEL_READY;
  const waitsForPayment = preview.status === PreviewStatus.UPLOADED && preview._count.orderItems > 0;
  // A model to review can be replaced by another one; a print-ready one is replaced on Processed.
  const replaces = !printReady && preview.status === PreviewStatus.MODEL_READY;
  if (!waitsForPayment && !replaces && !canTransition(preview.status, target)) {
    const reasons: Partial<Record<PreviewStatus, string>> = {
      UPLOADED: "Een 3D-model uploaden kan pas als de preview betaald is",
      GENERATING_POSE: "Er wordt nog een pose gemaakt: wacht tot die klaar is",
      APPROVED: "Dit model is al goedgekeurd: de printklare zip upload je op Processed",
      PRINT_READY: "Dit model is al klaar voor print: een nieuwe zip upload je op Processed",
      EXPIRED: "Deze preview is verlopen",
    };
    throw new PreviewConflictError(reasons[preview.status] ?? "Een 3D-model uploaden kan niet in deze status");
  }
  // Skipping the approval skips its check too: the animal is in the print's file name. A paid manual order gets it then.
  if (printReady && !waitsForPayment && !preview.animalType && !preview.forCollectible) {
    throw new PreviewConflictError("Kies eerst de diersoort: die komt in de bestandsnaam van de print");
  }
  return { preview, status: waitsForPayment ? preview.status : target };
}

/** Step 1 of an own 3D model: a signed URL straight to R2 (a model is too big to pass through our server). */
export async function createOwnModelUpload(id: string, printReady: boolean) {
  await ownModelTarget(id, printReady);
  const key = modelUploadKey(id);
  return { key, uploadUrl: await createUploadUrl(key, PRINT_FILE_CONTENT_TYPE) };
}

async function textureAsPng(texture: ModelZipContents["texture"]) {
  if (texture.extension === "png") return Buffer.from(texture.bytes);
  try {
    return await sharp(texture.bytes).png().toBuffer();
  } catch {
    throw new InvalidModelZipError("De textuur kon niet gelezen worden als afbeelding");
  }
}

/**
 * Step 2: the zip is in R2. Its files are stored like Meshy's (GLB for the viewer when there is one, OBJ + MTL + PNG
 * for printing), so the preview simply carries on after Meshy: review and approve, or, already print-ready, straight to
 * Processed with the zip itself as the print file. A running Meshy task is dropped: its webhook no longer finds it.
 */
/** Size, triangles and texture of a print zip; null when they can't be read (the upload goes on regardless). */
function safeModelMeta(zip: Uint8Array) {
  try {
    return readModelMeta(zip);
  } catch {
    return null;
  }
}

export async function confirmOwnModelUpload(
  id: string,
  input: { key: string; printReady: boolean },
  adminName: string,
): Promise<PreviewActionResult> {
  if (!isModelUploadKeyOf(id, input.key)) throw new PreviewConflictError("Ongeldige key");
  const { preview, status } = await ownModelTarget(id, input.printReady);
  if (!(await objectExists(input.key))) throw new PreviewConflictError("Upload niet gevonden, probeer opnieuw");

  let contents: ModelZipContents;
  let texture: Buffer;
  let zipBytes: Buffer;
  try {
    zipBytes = await getObject(input.key);
    contents = readModelZip(zipBytes);
    texture = await textureAsPng(contents.texture);
  } catch (err) {
    await deleteReplacedFiles([input.key]);
    throw err;
  }

  const keys = modelKeys(id, `own-${randomUUID()}`);
  const model: ModelFileKeys = { ...keys, glbKey: contents.glb ? keys.glbKey : null };
  await Promise.all([
    contents.glb ? putObject(keys.glbKey, Buffer.from(contents.glb), "model/gltf-binary") : null,
    putObject(keys.objKey, Buffer.from(contents.obj), "model/obj"),
    putObject(keys.mtlKey, Buffer.from(contents.mtl), "model/mtl"),
    putObject(keys.textureKey, texture, "image/png"),
  ]);

  const now = new Date();
  const saved = await prisma.$transaction(async (tx) => {
    const { count } = await tx.preview.updateMany({
      where: { id, status: preview.status },
      data: {
        status,
        ...model,
        meshyTaskId: null,
        error: null,
        downloadedAt: null,
        downloadedBy: null,
        ...NO_POSE_WORK,
        ...(input.printReady && { processedKey: input.key, processedAt: now, processedBy: adminName, processedMeta: safeModelMeta(zipBytes) ?? undefined }),
      },
    });
    if (count === 0) return false;
    await tx.previewStatusChange.create({
      data: {
        previewId: id,
        fromStatus: preview.status,
        toStatus: status,
        reason: input.printReady ? "Eigen 3D-model geüpload, al klaar voor print" : "Eigen 3D-model geüpload in plaats van Meshy",
        changedBy: adminName,
      },
    });
    return true;
  });
  if (!saved) {
    await deleteReplacedFiles([...modelKeyList(model), input.key]);
    throw new PreviewConflictError("Status is intussen gewijzigd");
  }

  // The zip is the print file when it's print-ready; otherwise its files are stored apart and it has no use any more.
  await deleteReplacedFiles([
    ...modelKeyList(preview),
    input.printReady ? (preview.processedKey !== input.key ? preview.processedKey : null) : input.key,
  ]);

  if (status !== PreviewStatus.UPLOADED) {
    // The Palley is now made especially for the customer, as when a pose is approved.
    await startProductionForPreview(id, adminName);
    if (status === PreviewStatus.PRINT_READY && preview.forCollectible) {
      await attachPreviewModel(id, adminName).catch((err) => console.error(`[previews] model of ${id} not attached:`, err));
    }
  }
  return { previewId: id, status };
}

/**
 * Approves one specific pose of all the attempts: it becomes the current pose and Meshy makes the 3D model from it (the
 * same step as "Pose goedkeuren"). The model of another pose stays until the new one is in (syncModelTask replaces it).
 */
export async function approvePoseCandidate(id: string, candidateId: string, adminName: string): Promise<PreviewActionResult> {
  const [preview, candidate] = await Promise.all([
    prisma.preview.findUnique({ where: { id }, select: { status: true, poseImageKey: true } }),
    prisma.poseCandidate.findFirst({ where: { id: candidateId, previewId: id }, select: { key: true } }),
  ]);
  if (!preview || !candidate) throw new PreviewNotFoundError(candidateId);
  assertTransition(preview.status, PreviewStatus.GENERATING_MODEL);

  if (preview.poseImageKey !== candidate.key) {
    const { count } = await prisma.preview.updateMany({ where: { id, status: preview.status }, data: { poseImageKey: candidate.key } });
    if (count === 0) throw new PreviewConflictError("Status is intussen gewijzigd");
  }
  return startModelGeneration(id, adminName);
}

/**
 * Approves 2 to 4 poses as views of the same pose (front, side, back…): Meshy's multi-image-to-3D makes one model from
 * all of them. The first is the front, so it becomes the current pose; the order of the others doesn't matter to Meshy.
 */
export async function approvePoseViews(id: string, candidateIds: string[], adminName: string): Promise<PreviewActionResult> {
  if (new Set(candidateIds).size !== candidateIds.length) throw new PreviewConflictError("Elke view mag maar één keer meedoen");
  if (candidateIds.length < MIN_MESHY_VIEWS || candidateIds.length > MAX_MESHY_VIEWS) {
    throw new PreviewConflictError(`Kies ${MIN_MESHY_VIEWS} tot ${MAX_MESHY_VIEWS} views`);
  }
  const [preview, candidates] = await Promise.all([
    prisma.preview.findUnique({ where: { id }, select: { status: true, poseImageKey: true } }),
    prisma.poseCandidate.findMany({ where: { id: { in: candidateIds }, previewId: id }, select: { id: true, key: true } }),
  ]);
  if (!preview || candidates.length !== candidateIds.length) throw new PreviewNotFoundError(id);
  assertTransition(preview.status, PreviewStatus.GENERATING_MODEL);

  const keys = candidateIds.map((candidateId) => candidates.find((candidate) => candidate.id === candidateId)!.key);
  if (preview.poseImageKey !== keys[0]) {
    const { count } = await prisma.preview.updateMany({ where: { id, status: preview.status }, data: { poseImageKey: keys[0] } });
    if (count === 0) throw new PreviewConflictError("Status is intussen gewijzigd");
  }
  return startModelGeneration(id, adminName, keys);
}

/** A view for Meshy's multi-image-to-3D: smaller and as WebP, since up to four go as data URIs in one request. */
async function meshyView(key: string): Promise<MeshyImage> {
  const image = await sharp(await getObject(key))
    .resize(MESHY_VIEW_MAX_PX, MESHY_VIEW_MAX_PX, { fit: "inside", withoutEnlargement: true })
    .webp({ quality: 95 })
    .toBuffer();
  return { image, mimeType: "image/webp" };
}

/** The pose can still change: a new attempt, an upload, or the first one still to come. */
function poseIsOpen(status: PreviewStatus) {
  return status === PreviewStatus.UPLOADED || status === PreviewStatus.POSE_READY || canTransition(status, PreviewStatus.POSE_READY);
}

function toPoseWork(preview: { poseWorkBy: string | null; poseWorkSince: Date | null; poseWorkNote: string | null }): PoseWork | null {
  if (!preview.poseWorkBy) return null;
  return { by: preview.poseWorkBy, since: (preview.poseWorkSince ?? new Date()).toISOString(), note: preview.poseWorkNote };
}

/**
 * "Ik ben bezig met de pose": tells colleagues an admin is working on this pose (drawing views elsewhere, say), so they
 * don't start on it too. A notice, not a lock: everything else still works. Someone else's notice is only replaced when
 * they explicitly take it over. Claiming again yourself only changes the note.
 */
export async function claimPoseWork(id: string, adminName: string, input: PoseWorkClaimInput): Promise<PoseWork> {
  const preview = await prisma.preview.findUnique({ where: { id }, select: { status: true, poseWorkBy: true, poseWorkSince: true } });
  if (!preview) throw new PreviewNotFoundError(id);
  if (!poseIsOpen(preview.status)) throw new PreviewConflictError("De pose ligt al vast: hier werkt niemand meer aan");
  const mine = preview.poseWorkBy === adminName;
  if (preview.poseWorkBy && !mine && !input.takeOver) {
    throw new PreviewConflictError(`${preview.poseWorkBy} is al bezig met de pose`);
  }

  const data = { poseWorkBy: adminName, poseWorkSince: mine && preview.poseWorkSince ? preview.poseWorkSince : new Date(), poseWorkNote: input.note || null };
  // Only when nobody claimed or released it since we read it: two admins never both think it's theirs.
  const { count } = await prisma.preview.updateMany({ where: { id, poseWorkBy: preview.poseWorkBy }, data });
  if (count === 0) throw new PreviewConflictError("Iemand anders heeft de pose intussen opgeëist of vrijgegeven");
  return toPoseWork(data)!;
}

/** Done, or not working on it after all: the pose is free again. Anyone may do it, like taking over. */
export async function releasePoseWork(id: string) {
  const { count } = await prisma.preview.updateMany({ where: { id }, data: NO_POSE_WORK });
  if (count === 0) throw new PreviewNotFoundError(id);
  return { previewId: id };
}

/** The prompt for the next pose of a new collectible's model. Customers' Palleys follow the settings. */
export async function setPromptOverride(id: string, prompt: string) {
  const { count } = await prisma.preview.updateMany({ where: { id, forCollectible: true }, data: { promptOverride: prompt } });
  if (count === 0) {
    const exists = await prisma.preview.count({ where: { id } });
    if (!exists) throw new PreviewNotFoundError(id);
    throw new PreviewConflictError("Alleen bij een nieuwe collectible kun je de prompt per preview aanpassen");
  }
  return { previewId: id };
}

export async function generatePose(id: string): Promise<PreviewActionResult> {
  const preview = await prisma.preview.findUnique({
    where: { id },
    include: {
      // Only the photos the admin left in the prompt.
      photos: { where: { inPrompt: true }, orderBy: { createdAt: "asc" }, select: { key: true }, take: MAX_PHOTOS_PER_PREVIEW },
      // The extras the customer paid for (a Santa hat…): they go into the prompt.
      orderItems: { where: { order: { paidAt: { not: null } } }, select: { addons: true } },
    },
  });
  if (!preview) throw new PreviewNotFoundError(id);

  assertTransition(preview.status, PreviewStatus.GENERATING_POSE);

  if (preview.photos.length === 0) {
    throw new PreviewConflictError("Geen foto's in de prompt: vink er minstens één aan");
  }
  if (preview.poseAttempts >= MAX_POSE_ATTEMPTS) {
    throw new PreviewConflictError("Max pose attempts reached");
  }

  const claimed = await prisma.preview.updateMany({
    where: { id, status: preview.status },
    data: {
      status: PreviewStatus.GENERATING_POSE,
      error: null,
      poseAttempts: { increment: 1 },
    },
  });
  if (claimed.count === 0) {
    throw new PreviewConflictError("Already being processed");
  }

  try {
    const images = await Promise.all(
      preview.photos.map((photo) => getObject(photo.key)),
    );
    const { prompts } = await getShopSettings();
    const addons = preview.orderItems.flatMap((item) => item.addons);
    const prompt = preview.promptOverride?.trim() || posePrompt(prompts, preview.animalType, addons);
    const pose = await geminiGeneratePose({ images, prompt });

    const key = poseImageKey(id, pose.mimeType);
    await putObject(key, pose.image, pose.mimeType);

    // Een nieuwe pose maakt een bestaand model ongeldig. De vorige pose blijft: de admin vergelijkt en kiest er één.
    await prisma.$transaction([
      prisma.preview.update({
        where: { id },
        data: {
          status: PreviewStatus.POSE_READY,
          poseImageKey: key,
          ...NO_MODEL,
          meshyTaskId: null,
        },
      }),
      prisma.poseCandidate.create({ data: { previewId: id, key, source: "GENERATED" } }),
    ]);
    await deleteReplacedFiles(modelKeyList(preview));

    return { previewId: id, status: PreviewStatus.POSE_READY };
  } catch (err) {
    await prisma.preview.updateMany({
      where: { id, status: PreviewStatus.GENERATING_POSE },
      data: { status: PreviewStatus.FAILED, error: toErrorMessage(err) },
    });
    throw err;
  }
}

// Pose goedkeuren in the backoffice: the pose becomes a 3D model, and for the customer the order is now in production.
// With views (2 to 4 pose keys, the current pose first) Meshy makes the model from all of them (approvePoseViews).
export async function startModelGeneration(
  id: string,
  adminName: string,
  views?: string[],
): Promise<PreviewActionResult> {
  const preview = await prisma.preview.findUnique({
    where: { id },
    select: {
      status: true,
      poseImageKey: true,
      orderItems: {
        select: {
          quantity: true,
          cancelledQuantity: true,
          returnItems: { where: { returnRequest: { type: "CANCELLATION", status: { in: OPEN_RETURN_STATUSES } } }, select: { id: true } },
        },
      },
    },
  });
  if (!preview) throw new PreviewNotFoundError(id);

  assertTransition(preview.status, PreviewStatus.GENERATING_MODEL);
  // The customer asked to cancel this Palley (or it's cancelled): making it would cost credits and break the promise.
  if (preview.orderItems.some((item) => item.returnItems.length > 0)) {
    throw new PreviewConflictError("Er loopt een annulering voor deze Palley: handel die eerst af bij Retour");
  }
  if (preview.orderItems.length > 0 && preview.orderItems.every((item) => activeQuantity(item) <= 0)) {
    throw new PreviewConflictError("Deze Palley is geannuleerd");
  }

  const poseKey = preview.poseImageKey;
  if (!poseKey) {
    throw new PreviewConflictError("No pose image to build a model from");
  }
  const multiView = views !== undefined && views.length > 1;
  if (multiView && views[0] !== poseKey) {
    throw new PreviewConflictError("Status is intussen gewijzigd");
  }
  const usedKeys = multiView ? views : [poseKey];
  const taskType: MeshyTaskType = multiView ? "MULTI_IMAGE_TO_3D" : "IMAGE_TO_3D";

  const claimed = await prisma.preview.updateMany({
    where: { id, status: preview.status },
    data: {
      status: PreviewStatus.GENERATING_MODEL,
      error: null,
      meshyTaskId: null,
      ...NO_POSE_WORK,
    },
  });
  if (claimed.count === 0) {
    throw new PreviewConflictError("Already being processed");
  }

  try {
    const taskId = multiView
      ? await createMultiImageTo3dTask(await Promise.all(usedKeys.map(meshyView)))
      : await createImageTo3dTask({
          image: await getObject(poseKey),
          mimeType: mimeTypeForKey(poseKey),
        });
    await prisma.preview.update({
      where: { id },
      data: { meshyTaskId: taskId, meshyTaskType: taskType },
    });
  } catch (err) {
    await prisma.preview.updateMany({
      where: { id, status: PreviewStatus.GENERATING_MODEL },
      data: { status: PreviewStatus.FAILED, error: toErrorMessage(err) },
    });
    throw err;
  }
  // Which of the attempts was approved, for the record (a pose from before the candidates has no row). All views of one
  // model get the same moment: that's how deleteUnchosenPoses knows which ones belong together.
  await prisma.poseCandidate.updateMany({
    where: { previewId: id, key: { in: usedKeys } },
    data: { approvedAt: new Date(), approvedBy: adminName },
  });
  // Outside the try: the model is on its way whatever happens with the mail.
  await startProductionForPreview(id, adminName);
  return { previewId: id, status: PreviewStatus.GENERATING_MODEL };
}

const SYNC_SELECT = {
  id: true,
  status: true,
  meshyTaskId: true,
  meshyTaskType: true,
  glbKey: true,
  objKey: true,
  mtlKey: true,
  textureKey: true,
} as const;

type SyncablePreview = ModelFileKeys & {
  id: string;
  status: PreviewStatus;
  meshyTaskId: string | null;
  meshyTaskType: MeshyTaskType;
};

// Kern van de Meshy-flow: vraagt de taak op bij Meshy en verwerkt het resultaat.
// Wordt aangeroepen door de webhook én door de knop "Status ophalen".
async function syncModelTask(
  preview: SyncablePreview,
): Promise<PreviewActionResult> {
  const taskId = preview.meshyTaskId;
  const unchanged = { previewId: preview.id, status: preview.status };

  // Alleen previews die op Meshy wachten. Al de rest is al verwerkt
  // (bv. een dubbele webhook) en laten we met rust.
  if (preview.status !== PreviewStatus.GENERATING_MODEL || !taskId) {
    return unchanged;
  }

  // De bron van waarheid is Meshy zelf, niet de webhook-payload.
  const task = await getMeshyTask(taskId, preview.meshyTaskType);
  if (!isFinishedStatus(task.status)) return unchanged;

  const lock = {
    id: preview.id,
    status: PreviewStatus.GENERATING_MODEL,
    meshyTaskId: taskId,
  };

  const urls = task.status === "SUCCEEDED" ? getModelFileUrls(task) : null;
  if (!urls) {
    await prisma.preview.updateMany({
      where: lock,
      data: {
        status: PreviewStatus.FAILED,
        error:
          task.status === "SUCCEEDED"
            ? "Meshy result is missing glb, obj, mtl or texture"
            : task.task_error?.message ||
              `Meshy task ended with status ${task.status}`,
      },
    });
    return { previewId: preview.id, status: PreviewStatus.FAILED };
  }

  // Vanaf hier: fouten in download of opslag zetten de preview NIET op FAILED.
  // De taak bij Meshy blijft geldig, dus een volgende sync kan het opnieuw proberen.
  const [glb, obj, mtl, texture] = await Promise.all([
    downloadModel(urls.glb),
    downloadModel(urls.obj),
    downloadModel(urls.mtl),
    downloadModel(urls.texture),
  ]);

  const keys = modelKeys(preview.id, taskId);
  await Promise.all([
    putObject(keys.glbKey, glb, "model/gltf-binary"),
    putObject(keys.objKey, obj, "model/obj"),
    putObject(keys.mtlKey, mtl, "model/mtl"),
    putObject(keys.textureKey, texture, "image/png"),
  ]);

  const { count } = await prisma.preview.updateMany({
    where: lock,
    data: {
      status: PreviewStatus.MODEL_READY,
      ...keys,
      downloadedAt: null,
      downloadedBy: null,
    },
  });
  if (count === 0) return unchanged; // iemand anders was ons voor

  // Oude bestanden weg, behalve als het dezelfde keys zijn (zelfde taak).
  const newKeys = modelKeyList(keys);
  await deleteReplacedFiles(
    modelKeyList(preview).filter((key) => !newKeys.includes(key)),
  );
  return { previewId: preview.id, status: PreviewStatus.MODEL_READY };
}

export async function syncModel(id: string): Promise<PreviewActionResult> {
  const preview = await prisma.preview.findUnique({
    where: { id },
    select: SYNC_SELECT,
  });
  if (!preview) throw new PreviewNotFoundError(id);
  if (
    preview.status !== PreviewStatus.GENERATING_MODEL ||
    !preview.meshyTaskId
  ) {
    throw new PreviewConflictError("No model generation in progress");
  }
  return syncModelTask(preview);
}

export async function handleMeshyWebhook(input: {
  token: string;
  taskId: string;
  status?: string;
}): Promise<PreviewActionResult | null> {
  assertValidWebhookToken(input.token);

  // Tussentijdse meldingen (voortgang) negeren we zonder Meshy te bevragen.
  if (input.status && !isFinishedStatus(input.status)) return null;

  const preview = await prisma.preview.findUnique({
    where: { meshyTaskId: input.taskId },
    select: SYNC_SELECT,
  });
  if (!preview) return null; // onbekende taak, bv. een oude testtaak
  return syncModelTask(preview);
}

// Vraagt de stand op bij Meshy voor de previewpagina. Mag de pagina nooit
// laten crashen: lukt het niet, dan tonen we gewoon geen voortgang.
async function getMeshyProgress(taskId: string, type: MeshyTaskType): Promise<MeshyProgress | null> {
  try {
    const task = await getMeshyTask(taskId, type);
    return {
      status: task.status,
      progress: task.progress ?? null,
      precedingTasks: task.preceding_tasks ?? null,
    };
  } catch (err) {
    console.error("Could not fetch Meshy progress:", toErrorMessage(err));
    return null;
  }
}

async function getPrintName(id: string) {
  return printBaseName(await prisma.preview.findUniqueOrThrow({ where: { id }, select: PRINT_NAME_SELECT }));
}

function signedUrlOrNull(key: string | null) {
  return key ? createDownloadUrl(key) : Promise.resolve(null);
}

export async function getPreviewForAdmin(
  id: string,
): Promise<AdminPreviewDetail | null> {
  const preview = await prisma.preview.findUnique({
    where: { id },
    select: {
      id: true,
      status: true,
      email: true,
      error: true,
      quantity: true,
      createdAt: true,
      poseImageKey: true,
      poseCandidates: {
        orderBy: { createdAt: "asc" },
        select: { id: true, key: true, source: true, createdBy: true, createdAt: true, approvedAt: true, approvedBy: true },
      },
      // De betaalde order van deze preview (eigen checkout), voor de link en de opmerking van de klant.
      orderItems: {
        where: { order: { paidAt: { not: null } } },
        orderBy: { order: { paidAt: "desc" } },
        take: 1,
        select: {
          notes: true,
          addons: true,
          order: { select: { id: true, number: true, status: true, batch: { select: { status: true } } } },
        },
      },
      glbKey: true,
      objKey: true,
      textureKey: true,
      downloadedAt: true,
      poseAttempts: true,
      animalType: true,
      meshyTaskId: true,
      meshyTaskType: true,
      poseWorkBy: true,
      poseWorkSince: true,
      poseWorkNote: true,
      forCollectible: true,
      processedKey: true,
      _count: { select: { orderItems: { where: { order: { createdBy: { not: null } } } }, collectibleModels: true } },
      targetCollectible: { select: { id: true } },
      promptOverride: true,
      photos: {
        orderBy: { createdAt: "asc" },
        select: { id: true, key: true, uploadedBy: true, inPrompt: true },
      },
      statusChanges: {
        orderBy: { createdAt: "desc" },
        select: {
          fromStatus: true,
          toStatus: true,
          reason: true,
          changedBy: true,
          createdAt: true,
        },
      },
    },
  });
  if (!preview) return null;
  const isGeneratingModel =
    preview.status === PreviewStatus.GENERATING_MODEL && preview.meshyTaskId;

  const canApprovePose = canTransition(preview.status, PreviewStatus.GENERATING_MODEL);
  let generatedNr = 0;
  // Without a GLB (an own model can come without one) the viewer shows the OBJ with its texture.
  const objModel = !preview.glbKey && preview.objKey && preview.textureKey ? { objKey: preview.objKey, textureKey: preview.textureKey } : null;
  const [photos, poseImageUrl, glbUrl, meshyProgress, poseCandidates, objUrl, textureUrl] = await Promise.all([
    Promise.all(
      preview.photos.map(async (photo) => ({
        id: photo.id,
        url: await createDownloadUrl(photo.key),
        uploadedBy: photo.uploadedBy,
        inPrompt: photo.inPrompt,
      })),
    ),
    signedUrlOrNull(preview.poseImageKey),
    signedUrlOrNull(preview.glbKey),
    isGeneratingModel
      ? getMeshyProgress(preview.meshyTaskId!, preview.meshyTaskType)
      : Promise.resolve(null),
    Promise.all(
      preview.poseCandidates.map(async (candidate) => ({
        id: candidate.id,
        url: await createDownloadUrl(candidate.key),
        source: candidate.source,
        label: candidate.source === "GENERATED" ? `Poging ${++generatedNr}` : "Eigen pose",
        createdBy: candidate.createdBy,
        createdAt: candidate.createdAt.toISOString(),
        approvedAt: candidate.approvedAt?.toISOString() ?? null,
        approvedBy: candidate.approvedBy,
        current: candidate.key === preview.poseImageKey,
      })),
    ),
    signedUrlOrNull(objModel?.objKey ?? null),
    signedUrlOrNull(objModel?.textureKey ?? null),
  ]);
  const waitsForPayment = preview.status === PreviewStatus.UPLOADED && preview._count.orderItems > 0;
  const uploadedPoses = preview.poseCandidates.filter((candidate) => candidate.source === "UPLOADED").length;
  // The order line whose edition (keychain or figure) the customer may still change: an open order, not at JLC yet.
  const editionItem = await prisma.orderItem.findFirst({
    where: { previewId: id, order: { status: { in: ["PENDING_PAYMENT", "PAID", "IN_PRODUCTION"] } } },
    orderBy: { order: { createdAt: "desc" } },
    select: { edition: true, attachment: true, order: { select: { batch: { select: { status: true } } } } },
  });

  return {
    id: preview.id,
    status: preview.status,
    email: preview.email,
    error: preview.error,
    order: preview.orderItems[0]
      ? {
          id: preview.orderItems[0].order.id,
          number: preview.orderItems[0].order.number,
          status: preview.orderItems[0].order.status,
          batchStatus: preview.orderItems[0].order.batch?.status ?? null,
          notes: preview.orderItems[0].notes,
        }
      : null,
    printName: await getPrintName(preview.id),
    addons: addonLabels(preview.orderItems[0]?.addons),
    quantity: preview.quantity,
    createdAt: preview.createdAt.toISOString(),
    photos,
    canAddPhoto: photos.length < MAX_STORED_PHOTOS_PER_PREVIEW,
    edition: editionItem?.edition
      ? {
          edition: editionItem.edition,
          attachment: editionItem.attachment,
          locked: editionItem.order.batch !== null && editionItem.order.batch.status !== "OPEN",
        }
      : null,
    statusChanges: preview.statusChanges.map((change) => ({
      ...change,
      createdAt: change.createdAt.toISOString(),
    })),
    poseImageUrl,
    poseCandidates,
    canApprovePose,
    canUploadPose:
      (preview.status === PreviewStatus.POSE_READY ||
        preview.status === PreviewStatus.UPLOADED ||
        canTransition(preview.status, PreviewStatus.POSE_READY)) &&
      uploadedPoses < MAX_UPLOADED_POSES,
    uploadedPosesLeft: Math.max(0, MAX_UPLOADED_POSES - uploadedPoses),
    // A notice left behind on a settled pose (via the emergency status) means nothing any more.
    poseWork: poseIsOpen(preview.status) ? toPoseWork(preview) : null,
    canClaimPoseWork: poseIsOpen(preview.status),
    glbUrl,
    objModelUrls: objUrl && textureUrl ? { obj: objUrl, texture: textureUrl } : null,
    canUploadModel:
      waitsForPayment ||
      preview.status === PreviewStatus.MODEL_READY ||
      canTransition(preview.status, PreviewStatus.MODEL_READY),
    hasModel: preview.objKey !== null || preview.glbKey !== null,
    inBlender: preview.status === PreviewStatus.APPROVED && preview.downloadedAt !== null,
    hasProcessedFile: preview.processedKey !== null,
    animalType: preview.animalType,
    meshyTaskId: preview.meshyTaskId,
    meshyMultiView: preview.meshyTaskId !== null && preview.meshyTaskType === "MULTI_IMAGE_TO_3D",
    meshyProgress,
    // A collectible needn't be one of the shop's animals (a lion, a dragon); a customer's Palley needs its species.
    canApprove:
      canTransition(preview.status, PreviewStatus.APPROVED) &&
      (preview.animalType !== null || preview.forCollectible),
    canGeneratePose: canTransition(
      preview.status,
      PreviewStatus.GENERATING_POSE,
    ),
    poseAttemptsLeft: Math.max(0, MAX_POSE_ATTEMPTS - preview.poseAttempts),
    canStartModel:
      canTransition(preview.status, PreviewStatus.GENERATING_MODEL) &&
      preview.poseImageKey !== null,
    canSyncModel:
      preview.status === PreviewStatus.GENERATING_MODEL &&
      preview.meshyTaskId !== null,
    forCollectible: preview.forCollectible,
    collectibleId: preview.targetCollectible?.id ?? null,
    // A print-ready model that didn't become a version of its collectible by itself (the copy failed): retry.
    canAttachModel:
      preview.forCollectible &&
      preview._count.collectibleModels === 0 &&
      preview.status === PreviewStatus.PRINT_READY &&
      preview.processedKey !== null,
    prompt:
      preview.promptOverride?.trim() ||
      posePrompt((await getShopSettings()).prompts, preview.animalType, preview.orderItems[0]?.addons ?? []),
  };
}

const REVIEWABLE_STATUSES = [
  ...new Set([
    ...statusesThatCanTransitionTo(PreviewStatus.GENERATING_POSE),
    ...statusesThatCanTransitionTo(PreviewStatus.GENERATING_MODEL),
    ...statusesThatCanTransitionTo(PreviewStatus.MODEL_READY), // wacht op Meshy
    ...statusesThatCanTransitionTo(PreviewStatus.APPROVED),
  ]),
];

export async function listPreviewsForReview(): Promise<ReviewListItem[]> {
  const previews = await prisma.preview.findMany({
    where: { status: { in: REVIEWABLE_STATUSES } },
    orderBy: { createdAt: "asc" },
    take: REVIEW_LIST_LIMIT,
    select: {
      status: true,
      email: true,
      error: true,
      createdAt: true,
      quantity: true,
      poseWorkBy: true,
      photos: { orderBy: { createdAt: "asc" }, select: { key: true } },
      ...PRINT_NAME_SELECT,
    },
  });

  // Signed URL's maken gebeurt lokaal (geen request naar R2), dus ook voor
  // 100 previews met 4 foto's blijft dit snel.
  return Promise.all(
    previews.map(async (preview) => ({
      id: preview.id,
      status: preview.status,
      email: preview.email,
      error: preview.error,
      createdAt: preview.createdAt.toISOString(),
      orderNumber: paidOrderNumber(preview),
      printName: printBaseName(preview),
      forCollectible: preview.forCollectible,
      quantity: preview.quantity,
      addons: addonLabels(preview.orderItems[0]?.addons),
      poseWorkBy: poseIsOpen(preview.status) ? preview.poseWorkBy : null,
      photoUrls: await Promise.all(
        preview.photos.map((photo) => createDownloadUrl(photo.key)),
      ),
    })),
  );
}

const APPROVED_STATUSES = [PreviewStatus.APPROVED, PreviewStatus.PRINT_READY];

// Goedgekeurd én alle drie de printbestanden aanwezig. Previews van vóór de
// overstap naar OBJ hebben alleen een GLB en vallen hier dus buiten.
const DOWNLOADABLE = {
  status: { in: APPROVED_STATUSES },
  objKey: { not: null },
  mtlKey: { not: null },
  textureKey: { not: null },
};

export async function listApprovedModels() {
  // Alleen wat nog naar Blender moet. Verwerkte modellen staan op Processed.
  const previews = await prisma.preview.findMany({
    where: { ...DOWNLOADABLE, status: PreviewStatus.APPROVED },
    orderBy: { createdAt: "asc" },
    select: {
      status: true,
      quantity: true,
      createdAt: true,
      downloadedAt: true,
      downloadedBy: true,
      ...PRINT_NAME_SELECT,
    },
  });

  return previews.map((p) => ({
    id: p.id,
    printName: printBaseName(p),
    status: p.status,
    quantity: p.quantity,
    createdAt: p.createdAt.toISOString(),
    downloadedAt: p.downloadedAt?.toISOString() ?? null,
    downloadedBy: p.downloadedBy,
  }));
}

// Markeert de modellen als gedownload en geeft per model drie downloadlinks
// terug: OBJ, MTL en PNG, met dezelfde basisnaam zodat ze samen horen.
// Markeert de modellen als gedownload en geeft per model de printnaam en
// drie signed URL's terug. De browser maakt er zelf de zip(s) van.
export async function downloadModels(
  previewIds: string[],
  adminName: string,
): Promise<PrintDownload[]> {
  const previews = await prisma.preview.findMany({
    where: { id: { in: previewIds }, ...DOWNLOADABLE },
    orderBy: { createdAt: "asc" },
    select: {
      objKey: true,
      mtlKey: true,
      textureKey: true,
      ...PRINT_NAME_SELECT,
    },
  });

  await prisma.preview.updateMany({
    where: { id: { in: previews.map((p) => p.id) } },
    data: { downloadedAt: new Date(), downloadedBy: adminName },
  });

  return Promise.all(
    previews.map(async (p) => {
      const [obj, mtl, texture] = await Promise.all([
        createDownloadUrl(p.objKey!),
        createDownloadUrl(p.mtlKey!),
        createDownloadUrl(p.textureKey!),
      ]);
      return {
        previewId: p.id,
        baseName: printBaseName(p),
        urls: { obj, mtl, texture },
      };
    }),
  );
}

// Alles voor de dashboardpagina in één aanroep: tellingen + zoekresultaten.
export async function getAdminDashboard(query = ""): Promise<AdminDashboard> {
  const q = query.trim();

  const [byStatus, toDownload, results] = await Promise.all([
    prisma.preview.groupBy({ by: ["status"], _count: { _all: true } }),
    prisma.preview.count({ where: { ...DOWNLOADABLE, downloadedAt: null } }),
    q ? searchPreviews(q) : Promise.resolve([]),
  ]);

  const countOf = (statuses: PreviewStatus[]) =>
    byStatus
      .filter((row) => statuses.includes(row.status))
      .reduce((sum, row) => sum + row._count._all, 0);

  return {
    stats: {
      toReview: countOf(REVIEWABLE_STATUSES),
      toDownload,
      failed: countOf([PreviewStatus.FAILED]),
      approved: countOf(APPROVED_STATUSES),
    },
    query: q,
    results,
  };
}

// Zoekt op preview-id (exact), PRV-ref, e-mail of ordernummer (deel van).
async function searchPreviews(q: string): Promise<AdminPreviewListItem[]> {
  const isId = z.uuid().safeParse(q).success;
  const refPrefix = parsePreviewRef(q.toUpperCase());

  const previews = await prisma.preview.findMany({
    where: isId
      ? { id: q }
      : {
          OR: [
            { email: { contains: q, mode: "insensitive" } },
            { orderItems: { some: { order: { number: { contains: q, mode: "insensitive" } } } } },
            ...(refPrefix ? [{ id: { startsWith: refPrefix } }] : []),
          ],
        },
    orderBy: { createdAt: "desc" },
    take: SEARCH_LIMIT,
    select: {
      id: true,
      status: true,
      email: true,
      error: true,
      createdAt: true,
    },
  });

  return previews.map((p) => ({ ...p, createdAt: p.createdAt.toISOString() }));
}
