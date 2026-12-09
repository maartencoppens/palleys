"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { deletePoseWork, postPoseWork } from "@/core/modules/previews/api";
import { MAX_POSE_WORK_NOTE_LENGTH, type PoseWork } from "@/core/modules/previews/types";
import { getApiErrorMessage } from "@/core/networking/api";
import { formatDateTime } from "@/core/utils/format";
import { Button } from "@/components/design/Button";
import { Input } from "@/components/design/form";

/**
 * Asks before changing a pose a colleague is working on. `busyBy` is that colleague (null: nobody, or it's yourself).
 * Only a question: the notice is never a lock.
 */
export function confirmOthersPoseWork(busyBy: string | null) {
  return !busyBy || window.confirm(`${busyBy} is bezig met deze pose. Toch doorgaan?`);
}

type PoseWorkClaimProps = {
  previewId: string;
  poseWork: PoseWork | null;
  /** The logged-in admin's name, to tell your own notice from a colleague's. */
  currentAdmin: string;
};

/*
 * "Ik ben bezig met de pose": tells colleagues someone is working on this pose (drawing views in another tool, say), so
 * nobody starts on it twice. Yours: change the note or release it. A colleague's: shown loud and clear, with a way to
 * take it over (they may have forgotten to release it).
 */
export function PoseWorkClaim({ previewId, poseWork, currentAdmin }: PoseWorkClaimProps) {
  const router = useRouter();
  const mine = poseWork?.by === currentAdmin;
  const [note, setNote] = useState(mine ? (poseWork?.note ?? "") : "");
  const [saving, setSaving] = useState<"claim" | "release" | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function run(action: "claim" | "release", work: () => Promise<unknown>) {
    setSaving(action);
    setError(null);
    try {
      await work();
    } catch (e) {
      setError(getApiErrorMessage(e));
    } finally {
      setSaving(null);
      router.refresh();
    }
  }

  const claim = (takeOver = false) => run("claim", () => postPoseWork(previewId, { note: note.trim() || null, takeOver }));
  const release = () => run("release", () => deletePoseWork(previewId));

  const noteField = (
    <Input
      aria-label="Waaraan werk je? (optioneel)"
      placeholder="Waaraan? bv. zijaanzicht tekenen (optioneel)"
      maxLength={MAX_POSE_WORK_NOTE_LENGTH}
      value={note}
      onChange={(event) => setNote(event.target.value)}
      className="min-w-0 flex-1 basis-56"
    />
  );

  return (
    <div
      className={`rounded-3xl p-4 ${poseWork && !mine ? "bg-light-yellow" : "bg-white shadow-[0_0_0_1px_rgb(7_88_71/0.12)]"}`}
    >
      {!poseWork ? (
        <>
          <p className="text-sm leading-[1.5] text-text-muted">
            Werk je zelf aan deze pose, bv. views tekenen? Laat het je collega&apos;s weten, zodat niemand er dubbel aan begint.
          </p>
          <div className="mt-3 flex flex-wrap items-center gap-3">
            {noteField}
            <Button variant="secondary" loading={saving === "claim"} loadingText="Opslaan…" onClick={() => claim()}>
              Ik ben bezig met de pose
            </Button>
          </div>
        </>
      ) : mine ? (
        <>
          <p className="font-label text-sm font-bold text-medium-green">
            Jij bent bezig met deze pose <span className="font-normal text-text-muted tabular-nums">sinds {formatDateTime(poseWork.since)}</span>
          </p>
          <div className="mt-3 flex flex-wrap items-center gap-3">
            {noteField}
            <Button
              variant="secondary"
              loading={saving === "claim"}
              loadingText="Opslaan…"
              disabled={saving !== null || note.trim() === (poseWork.note ?? "")}
              onClick={() => claim()}
            >
              Notitie opslaan
            </Button>
            <Button variant="primary" loading={saving === "release"} loadingText="Vrijgeven…" disabled={saving !== null} onClick={release}>
              Klaar, vrijgeven
            </Button>
          </div>
        </>
      ) : (
        <div role="status" className="flex flex-wrap items-center gap-3">
          <p className="min-w-0 flex-1 basis-60 text-sm leading-[1.5] text-text-primary">
            <span className="font-label font-bold">{poseWork.by} is bezig met deze pose</span>{" "}
            <span className="text-text-muted tabular-nums">sinds {formatDateTime(poseWork.since)}</span>
            {poseWork.note && <span className="mt-0.5 block italic">“{poseWork.note}”</span>}
          </p>
          <Button
            variant="secondary"
            loading={saving === "claim"}
            loadingText="Overnemen…"
            onClick={() => {
              if (window.confirm(`De pose overnemen van ${poseWork.by}? Spreek het best eerst even af.`)) void claim(true);
            }}
          >
            Overnemen
          </Button>
        </div>
      )}
      {error && (
        <p role="alert" className="mt-2 text-sm text-[#a3341a]">
          {error}
        </p>
      )}
    </div>
  );
}
