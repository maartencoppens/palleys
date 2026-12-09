import { api } from "@/core/networking/api";
import axios from "axios";
import type { PreviewStatus } from "@/db/client";
import type { PoseWork, PreviewActionResult, PrintDownload } from "./types";
import { ALLOWED_IMAGE_TYPES, PRINT_FILE_CONTENT_TYPE, type ImageMimeType } from "@/data/uploads";

export async function postApprovePreview(previewId: string) {
  const { data } = await api.post<PreviewActionResult>(
    `/admin/previews/${previewId}/approve`,
  );
  return data;
}

export async function postGeneratePose(previewId: string) {
  const { data } = await api.post<PreviewActionResult>(
    `/admin/previews/${previewId}/generate-pose`,
    undefined,
    { timeout: 180_000 },
  );
  return data;
}

export async function postGenerateModel(previewId: string) {
  const { data } = await api.post<PreviewActionResult>(
    `/admin/previews/${previewId}/generate-model`,
  );
  return data;
}

export async function postSyncModel(previewId: string) {
  const { data } = await api.post<PreviewActionResult>(
    `/admin/previews/${previewId}/sync-model`,
    undefined,
    { timeout: 120_000 },
  );
  return data;
}

export async function postDownloadModels(previewIds: string[]) {
  const { data } = await api.post<{ downloads: PrintDownload[] }>(
    "/admin/previews/download",
    { previewIds },
  );
  return data.downloads;
}

export async function postAnimalType(
  previewId: string,
  animalType: string,
) {
  const { data } = await api.post<{
    previewId: string;
    animalType: string;
  }>(`/admin/previews/${previewId}/animal-type`, { animalType });
  return data;
}
// Admin-upload in drie stappen: signed URL vragen, rechtstreeks naar R2
// uploaden, en dan bevestigen zodat de server de foto pas dan opslaat.
export async function uploadAdminPhoto(previewId: string, file: File) {
  const { data } = await api.post<{ key: string; uploadUrl: string }>(
    `/admin/previews/${previewId}/photos`,
    { contentType: file.type, size: file.size },
  );
  // Gewone axios, niet de api-instance: dit gaat naar R2, niet naar /api.
  await axios.put(data.uploadUrl, file, {
    headers: { "Content-Type": file.type },
  });
  await api.post(`/admin/previews/${previewId}/photos/confirm`, {
    key: data.key,
  });
}

export async function deleteAdminPhoto(previewId: string, photoId: string) {
  await api.delete(`/admin/previews/${previewId}/photos/${photoId}`);
}

export async function patchPhotoInPrompt(previewId: string, photoId: string, inPrompt: boolean) {
  await api.patch(`/admin/previews/${previewId}/photos/${photoId}`, { inPrompt });
}

export async function putPreviewEdition(previewId: string, edition: string, attachment: string | null) {
  await api.put(`/admin/previews/${previewId}/edition`, { edition, attachment });
}

export async function postStatusOverride(
  previewId: string,
  status: PreviewStatus,
  reason: string,
  options: { inBlender?: boolean } = {},
) {
  const { data } = await api.post<PreviewActionResult>(
    `/admin/previews/${previewId}/status`,
    { status, reason, inBlender: options.inBlender ?? false },
  );
  return data;
}

/**
 * An own 3D model (zip with OBJ + MTL + texture) in three steps: a signed URL, straight to R2, then the server checks
 * it and moves the preview on. Always application/zip: the content type must match the one in the signed URL.
 */
export async function uploadOwnModel(previewId: string, file: File, printReady: boolean) {
  const { data } = await api.post<{ key: string; uploadUrl: string }>(`/admin/previews/${previewId}/model`, {
    size: file.size,
    printReady,
  });
  await axios.put(data.uploadUrl, file, { headers: { "Content-Type": PRINT_FILE_CONTENT_TYPE } });
  const { data: result } = await api.post<PreviewActionResult>(
    `/admin/previews/${previewId}/model/confirm`,
    { key: data.key, printReady },
    { timeout: 120_000 },
  );
  return result;
}

// ---------- Customer upload (public, /create) ----------

const EXTENSION_TYPES: Record<string, ImageMimeType> = {
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  webp: "image/webp",
};

// Some browsers leave file.type empty; fall back to the extension so R2 gets a proper content type.
function contentTypeOf(file: File): ImageMimeType {
  if ((ALLOWED_IMAGE_TYPES as readonly string[]).includes(file.type)) {
    return file.type as ImageMimeType;
  }
  const extension = file.name.split(".").pop()?.toLowerCase() ?? "";
  const type = EXTENSION_TYPES[extension];
  if (!type) throw new Error(`Unsupported photo type: ${file.name}`);
  return type;
}

/**
 * Creates an unpaid preview and uploads the photos straight to R2 via signed URLs.
 * The photos never pass through our server; the cart checks afterwards that they arrived.
 */
export async function uploadCustomerPhotos(files: File[]) {
  const photos = files.map((file) => ({ contentType: contentTypeOf(file), size: file.size }));
  const { data } = await api.post<{ previewId: string; uploadUrls: string[]; expiresAt: string }>(
    "/uploads",
    { photos },
  );
  // Plain axios, not the api instance: this goes to R2, not to /api.
  await Promise.all(
    files.map((file, index) =>
      axios.put(data.uploadUrls[index], file, {
        headers: { "Content-Type": photos[index].contentType },
      }),
    ),
  );
  return { previewId: data.previewId, expiresAt: data.expiresAt };
}

export async function putPromptOverride(previewId: string, prompt: string) {
  await api.put(`/admin/previews/${previewId}/prompt`, { prompt });
}

export async function uploadPose(previewId: string, file: File) {
  const form = new FormData();
  form.append("file", file);
  await api.post(`/admin/previews/${previewId}/pose`, form, { headers: { "Content-Type": "multipart/form-data" } });
}

export async function postApprovePoseCandidate(previewId: string, candidateId: string) {
  const { data } = await api.post<PreviewActionResult>(`/admin/previews/${previewId}/pose-candidates/${candidateId}/approve`);
  return data;
}

/** "Ik ben bezig met de pose", optionally taking it over from a colleague. */
export async function postPoseWork(previewId: string, input: { note?: string | null; takeOver?: boolean }) {
  const { data } = await api.post<PoseWork>(`/admin/previews/${previewId}/pose-work`, input);
  return data;
}

export async function deletePoseWork(previewId: string) {
  await api.delete(`/admin/previews/${previewId}/pose-work`);
}

/** 2 to 4 poses as views of the same pose, front first: Meshy makes one 3D model from all of them. */
export async function postApprovePoseViews(previewId: string, candidateIds: string[]) {
  const { data } = await api.post<PreviewActionResult>(`/admin/previews/${previewId}/pose-candidates/views`, { candidateIds });
  return data;
}
