"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { postApprovePoseCandidate, postApprovePoseViews, uploadPose } from "@/core/modules/previews/api";
import type { AdminPoseCandidate, PoseWork } from "@/core/modules/previews/types";
import { getApiErrorMessage } from "@/core/networking/api";
import { formatDateTime } from "@/core/utils/format";
import { Badge } from "@/components/design/Badge";
import { Button } from "@/components/design/Button";
import { ALLOWED_IMAGE_TYPES, MAX_UPLOAD_BYTES } from "@/data/uploads";
import { MAX_MESHY_VIEWS, MIN_MESHY_VIEWS } from "@/data/pipeline";
import { PoseComparison, type ComparedPose } from "./PoseComparison";
import { confirmOthersPoseWork, PoseWorkClaim } from "./PoseWorkClaim";

type PoseCandidatesProps = {
  previewId: string;
  photoUrls: string[];
  candidates: AdminPoseCandidate[];
  canApprove: boolean;
  canUpload: boolean;
  uploadsLeft: number;
  /** Who's working on the pose; shown above the poses, and asked about before changing it. */
  poseWork: PoseWork | null;
  canClaimPoseWork: boolean;
  currentAdmin: string;
};

/*
 * Every pose of this Palley side by side: the generated attempts and the admin's own uploads. The team compares them,
 * then approves exactly one, which Meshy turns into the 3D model. Or several views of the same pose (front, side,
 * back…), ticked in order with the front first: Meshy then makes one model from all of them. Older attempts are kept
 * until the model is approved.
 */
export function PoseCandidates({
  previewId,
  photoUrls,
  candidates,
  canApprove,
  canUpload,
  uploadsLeft,
  poseWork,
  canClaimPoseWork,
  currentAdmin,
}: PoseCandidatesProps) {
  const router = useRouter();
  const fileRef = useRef<HTMLInputElement>(null);
  const [approving, setApproving] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // The ticked views, in the order they were ticked: the first is the front.
  const [views, setViews] = useState<string[]>([]);
  const canPickViews = canApprove && candidates.length >= MIN_MESHY_VIEWS;
  const busy = approving !== null;
  // A colleague working on this pose: asked about before approving or uploading. Your own notice asks nothing.
  const busyBy = poseWork && poseWork.by !== currentAdmin ? poseWork.by : null;

  function toggleView(id: string) {
    setViews((current) =>
      current.includes(id) ? current.filter((view) => view !== id) : current.length < MAX_MESHY_VIEWS ? [...current, id] : current,
    );
  }

  async function approveViews() {
    if (!confirmOthersPoseWork(busyBy)) return;
    if (!window.confirm(`Eén 3D-model laten maken uit deze ${views.length} views? Dit kost Meshy-credits.`)) return;
    setApproving("views");
    setError(null);
    try {
      await postApprovePoseViews(previewId, views);
      setViews([]);
    } catch (e) {
      setError(getApiErrorMessage(e));
    } finally {
      setApproving(null);
      router.refresh(); // ook bij een fout: de status kan FAILED geworden zijn
    }
  }

  async function approve(pose: ComparedPose) {
    if (!confirmOthersPoseWork(busyBy)) return;
    if (!window.confirm(`${pose.label} goedkeuren en het 3D-model laten maken? Dit kost Meshy-credits.`)) return;
    setApproving(pose.id);
    setError(null);
    try {
      await postApprovePoseCandidate(previewId, pose.id);
    } catch (e) {
      setError(getApiErrorMessage(e));
    } finally {
      setApproving(null);
      router.refresh(); // ook bij een fout: de status kan FAILED geworden zijn
    }
  }

  // One after the other: each upload becomes the current pose, so the last file chosen ends up as the current one.
  async function upload(files: File[]) {
    if (!confirmOthersPoseWork(busyBy)) {
      if (fileRef.current) fileRef.current.value = "";
      return;
    }
    const tooLarge = files.filter((file) => file.size > MAX_UPLOAD_BYTES);
    const accepted = files.filter((file) => file.size <= MAX_UPLOAD_BYTES).slice(0, uploadsLeft);
    const skipped = files.length - tooLarge.length - accepted.length;
    setUploading(true);
    setError(null);
    const problems: string[] = [];
    if (tooLarge.length > 0) problems.push(`${tooLarge.map((file) => file.name).join(", ")}: groter dan 10 MB`);
    if (skipped > 0) problems.push(`${skipped} niet geüpload: maximum ${uploadsLeft} ${uploadsLeft === 1 ? "upload" : "uploads"} over`);
    try {
      for (const file of accepted) {
        try {
          await uploadPose(previewId, file);
        } catch (e) {
          problems.push(`${file.name}: ${getApiErrorMessage(e)}`);
        }
      }
    } finally {
      if (problems.length > 0) setError(problems.join(" · "));
      setUploading(false);
      if (fileRef.current) fileRef.current.value = "";
      router.refresh();
    }
  }

  const poses: ComparedPose[] = candidates.map(({ id, url, label, current }) => ({ id, url, label, current }));

  return (
    <section aria-labelledby="poses-title" className="space-y-4">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 id="poses-title" className="font-display text-xl font-medium text-medium-green">
          Poses {candidates.length > 0 && <span className="text-text-muted">({candidates.length})</span>}
        </h2>
        {canApprove && candidates.length > 1 && <p className="text-sm text-text-muted">Kies de beste en keur die goed.</p>}
      </div>

      {canClaimPoseWork && (
        // key: a new notice (someone else's, or none) starts the note field afresh.
        <PoseWorkClaim key={`${poseWork?.by}-${poseWork?.since}`} previewId={previewId} poseWork={poseWork} currentAdmin={currentAdmin} />
      )}

      {candidates.length === 0 ? (
        <div className="flex aspect-square w-full max-w-60 items-center justify-center rounded-3xl border-2 border-dashed border-medium-green/25 text-sm text-text-muted">
          Nog geen pose
        </div>
      ) : (
        /* Bewust <img> en geen next/image: afgeleid van klantfoto's, niet via de image optimizer (GDPR). */
        <ul className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,13rem),1fr))] gap-4">
          {candidates.map((candidate) => {
            const viewNr = views.indexOf(candidate.id) + 1;
            return (
              <li key={candidate.id}>
                <article
                  aria-label={candidate.label}
                  className={`flex h-full flex-col overflow-hidden rounded-3xl bg-white transition-shadow ${
                    candidate.current ? "shadow-[0_0_0_3px_var(--color-medium-green)]" : "shadow-[0_0_0_1px_rgb(7_88_71/0.12)]"
                  }`}
                >
                  <a
                    href={candidate.url}
                    target="_blank"
                    rel="noreferrer"
                    className="relative block aspect-square bg-off-white-dark/60 focus-visible:outline-3 focus-visible:outline-accent-highlights"
                    title="Op ware grootte openen"
                  >
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src={candidate.url} alt={candidate.label} className="size-full object-contain p-3" />
                    <span className="absolute top-3 left-3 flex flex-wrap gap-1.5">
                      {candidate.current && <Badge tone="neutral">Huidige</Badge>}
                      {candidate.approvedAt && <Badge tone="success">Goedgekeurd</Badge>}
                    </span>
                    {viewNr > 0 && (
                      <span
                        aria-hidden
                        className="absolute top-3 right-3 flex size-8 items-center justify-center rounded-full bg-orange font-label text-sm font-bold text-white tabular-nums"
                      >
                        {viewNr}
                      </span>
                    )}
                  </a>
                  <div className="flex flex-1 flex-col gap-3 p-4">
                    <div className="min-w-0">
                      <h3 className="font-label text-base font-bold text-text-primary">{candidate.label}</h3>
                      <p className="mt-0.5 text-xs leading-[1.5] text-text-muted">
                        {candidate.source === "UPLOADED" ? `Geüpload door ${candidate.createdBy ?? "een admin"}` : "Gegenereerd"}
                        <br />
                        <span className="tabular-nums">{formatDateTime(candidate.createdAt)}</span>
                        {candidate.approvedAt && (
                          <>
                            <br />
                            Goedgekeurd door {candidate.approvedBy ?? "een admin"}
                          </>
                        )}
                      </p>
                    </div>
                    {canPickViews && (
                      <label className="mt-auto flex cursor-pointer items-center gap-2 text-sm text-text-primary has-disabled:cursor-not-allowed has-disabled:text-text-muted">
                        <input
                          type="checkbox"
                          className="size-4 accent-medium-green"
                          checked={viewNr > 0}
                          disabled={busy || (viewNr === 0 && views.length >= MAX_MESHY_VIEWS)}
                          onChange={() => toggleView(candidate.id)}
                        />
                        {viewNr === 0 ? "Als view gebruiken" : viewNr === 1 ? "View 1 · voorkant" : `View ${viewNr}`}
                      </label>
                    )}
                    {canApprove && (
                      <Button
                        variant={candidate.current ? "primary" : "secondary"}
                        className={canPickViews ? "w-full" : "mt-auto w-full"}
                        loading={approving === candidate.id}
                        loadingText="Taak starten…"
                        disabled={busy}
                        onClick={() => approve(candidate)}
                      >
                        Deze goedkeuren
                      </Button>
                    )}
                  </div>
                </article>
              </li>
            );
          })}
        </ul>
      )}

      {canPickViews && (
        <div className="flex flex-wrap items-center gap-3 rounded-3xl bg-white p-4 shadow-[0_0_0_1px_rgb(7_88_71/0.12)]">
          <p className="min-w-0 flex-1 basis-60 text-sm leading-[1.5] text-text-muted">
            Meerdere views van dezelfde pose? Vink er {MIN_MESHY_VIEWS} tot {MAX_MESHY_VIEWS} aan, de voorkant eerst: Meshy maakt
            er één 3D-model van.
          </p>
          {views.length > 0 && (
            <Button variant="secondary" disabled={busy} onClick={() => setViews([])}>
              Wissen
            </Button>
          )}
          <Button
            variant="primary"
            loading={approving === "views"}
            loadingText="Taak starten…"
            disabled={busy || views.length < MIN_MESHY_VIEWS}
            onClick={approveViews}
          >
            {views.length >= MIN_MESHY_VIEWS ? `3D-model uit ${views.length} views` : "3D-model uit views"}
          </Button>
        </div>
      )}

      <div className="flex flex-wrap items-center gap-3">
        {candidates.length > 0 && photoUrls.length > 0 && (
          <PoseComparison photoUrls={photoUrls} poses={poses} onApprove={canApprove ? approve : undefined} approving={approving} />
        )}
        {canUpload && (
          <>
            <input
              ref={fileRef}
              type="file"
              multiple
              accept={ALLOWED_IMAGE_TYPES.join(",")}
              className="sr-only"
              id="pose-upload"
              onChange={(e) => {
                const files = Array.from(e.target.files ?? []);
                if (files.length > 0) void upload(files);
              }}
            />
            <Button variant="secondary" loading={uploading} loadingText="Uploaden…" onClick={() => fileRef.current?.click()}>
              Eigen poses uploaden
            </Button>
            <span className="text-sm text-text-muted">
              Telt niet mee voor de pogingen · nog {uploadsLeft} {uploadsLeft === 1 ? "upload" : "uploads"}
            </span>
          </>
        )}
      </div>
      {error && (
        <p role="alert" className="text-sm text-[#a3341a]">
          {error}
        </p>
      )}
    </section>
  );
}
