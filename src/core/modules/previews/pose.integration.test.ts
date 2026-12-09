import { randomUUID } from "node:crypto";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

/*
 * Pose attempts side by side and choosing one: generated attempts are kept, an admin's own upload joins them without
 * using up an attempt, approving a specific one makes the 3D model from exactly that one, and once the model is approved
 * the others are cleaned up. Several poses can also go to Meshy as views of the same pose (multi-image-to-3D), the
 * front first; those views all stay once the model is approved. Also a pose uploaded with a manual order: the preview
 * waits at "pose ready", never more.
 * Against the local database; R2, Gemini and Meshy are mocked.
 */

const storage = vi.hoisted(() => ({ objects: new Map<string, Buffer>() }));
vi.mock("@/core/networking/external/storage-client", () => ({
  objectExists: async (key: string) => storage.objects.has(key),
  createDownloadUrl: async (key: string) => `https://r2.test/${key}`,
  createUploadUrl: async (key: string) => `https://r2.test/upload/${key}`,
  putObject: async (key: string, body: Buffer) => void storage.objects.set(key, body),
  deleteObject: async (key: string) => void storage.objects.delete(key),
  getObject: async (key: string) => storage.objects.get(key) ?? Buffer.from(""),
}));

const gemini = vi.hoisted(() => ({ calls: 0 }));
vi.mock("@/core/networking/external/gemini-client", () => ({
  generatePose: async () => {
    gemini.calls++;
    return { image: Buffer.from(`generated pose ${gemini.calls}`), mimeType: "image/png" };
  },
}));

const meshy = vi.hoisted(() => ({ images: [] as string[], views: [] as Buffer[][] }));
vi.mock("@/core/networking/external/meshy-client", () => ({
  MeshyError: class MeshyError extends Error {},
  assertValidWebhookToken: () => undefined,
  createImageTo3dTask: async (input: { image: Buffer }) => {
    meshy.images.push(input.image.toString());
    return `task-${randomUUID()}`;
  },
  createMultiImageTo3dTask: async (images: { image: Buffer; mimeType: string }[]) => {
    meshy.views.push(images.map((view) => view.image));
    return `task-${randomUUID()}`;
  },
  getMeshyTask: async () => ({ status: "IN_PROGRESS" }),
  getModelFileUrls: () => null,
  downloadModel: async () => Buffer.from(""),
  isFinishedStatus: () => false,
}));

vi.mock("@/core/networking/external/email-client", () => ({
  EmailError: class EmailError extends Error {},
  isEmailConfigured: () => false,
  sendEmail: async () => false,
}));

const { default: sharp } = await import("sharp");
const { prisma } = await import("@/db/client");
const { createManualOrder } = await import("@/core/modules/orders/admin");
const { manualOrderSchema } = await import("@/core/modules/orders/types");
const { recordManualPayment } = await import("@/core/modules/payments/service");
const {
  approvePoseCandidate,
  approvePoseViews,
  approvePreview,
  claimPoseWork,
  generatePose,
  getPreviewForAdmin,
  listPreviewsForReview,
  releasePoseWork,
  uploadPose,
} = await import("./service");
const { MAX_MESHY_VIEWS, MAX_POSE_ATTEMPTS, MAX_UPLOADED_POSES } = await import("@/data/pipeline");

const ADMIN = "Test Admin";
const createdOrders = new Set<string>();
const createdPreviews = new Set<string>();

const image = (color: string) => sharp({ create: { width: 16, height: 16, channels: 3, background: color } }).png().toBuffer();

async function manualOrder(payment: "later" | "paid") {
  const result = await createManualOrder(
    manualOrderSchema.parse({
      customer: { firstName: "Pose", lastName: "Testmans" },
      lines: [{ kind: "personalized", animal: "dog", edition: "keychain", quantity: 1 }],
      delivery: { type: "handover" },
      payment: payment === "paid" ? { type: "paid", method: "cash" } : { type: "later" },
      sendConfirmation: false,
    }),
    ADMIN,
  );
  createdOrders.add(result.orderId);
  return { orderId: result.orderId, previewId: result.previews[0].previewId };
}

/** A paid preview with a photo, ready for the pipeline. */
async function paidPreview() {
  const { previewId } = await manualOrder("paid");
  const photo = `previews/${previewId}/photo-${randomUUID()}.jpg`;
  storage.objects.set(photo, Buffer.from("photo"));
  await prisma.previewPhoto.create({ data: { previewId, key: photo, uploadedBy: ADMIN } });
  return previewId;
}

const loadPreview = (id: string) =>
  prisma.preview.findUniqueOrThrow({ where: { id }, include: { poseCandidates: { orderBy: { createdAt: "asc" } } } });

beforeEach(() => {
  meshy.images.length = 0;
  meshy.views.length = 0;
});

afterAll(async () => {
  const ids = [...createdOrders];
  const items = await prisma.orderItem.findMany({ where: { orderId: { in: ids } }, select: { previewId: true } });
  await prisma.orderStatusChange.deleteMany({ where: { orderId: { in: ids } } });
  await prisma.orderItem.deleteMany({ where: { orderId: { in: ids } } });
  await prisma.payment.deleteMany({ where: { orderId: { in: ids } } });
  await prisma.shipment.deleteMany({ where: { orderId: { in: ids } } });
  await prisma.order.deleteMany({ where: { id: { in: ids } } });
  await prisma.preview.deleteMany({ where: { id: { in: [...items.flatMap((item) => item.previewId ?? []), ...createdPreviews] } } });
  await prisma.$disconnect();
});

describe("a pose uploaded with a manual order", () => {
  it("waits until the order is paid, then stands at pose ready without starting Meshy", async () => {
    const { orderId, previewId } = await manualOrder("later");
    await uploadPose(previewId, await image("#ff0000"), ADMIN);

    let preview = await loadPreview(previewId);
    expect(preview.status).toBe("UPLOADED");
    expect(preview.poseCandidates).toHaveLength(1);
    expect(preview.poseCandidates[0]).toMatchObject({ source: "UPLOADED", createdBy: ADMIN, approvedAt: null });
    expect(preview.poseImageKey).toBe(preview.poseCandidates[0].key);
    expect(storage.objects.has(preview.poseImageKey!)).toBe(true);

    await recordManualPayment(orderId, "transfer", ADMIN, { sendConfirmation: false });
    preview = await loadPreview(previewId);
    expect(preview.status).toBe("POSE_READY");
    expect(preview.poseAttempts).toBe(0);
    expect(meshy.images).toHaveLength(0);

    // The same flow as a generated pose from here: approve it, or still generate a new one.
    const detail = await getPreviewForAdmin(previewId);
    expect(detail).toMatchObject({ canApprovePose: true, canGeneratePose: true, poseAttemptsLeft: MAX_POSE_ATTEMPTS });
    expect(detail?.poseCandidates).toEqual([expect.objectContaining({ label: "Eigen pose", createdBy: ADMIN, current: true })]);
  });

  it("is at pose ready right away when the order was paid on the spot", async () => {
    const { previewId } = await manualOrder("paid");
    expect((await loadPreview(previewId)).status).toBe("PAID");
    await uploadPose(previewId, await image("#00ff00"), ADMIN);
    expect((await loadPreview(previewId)).status).toBe("POSE_READY");
    expect(meshy.images).toHaveLength(0);
  });

  it("is refused for a website upload that nobody paid for", async () => {
    const preview = await prisma.preview.create({ data: { expiresAt: new Date(Date.now() + 3_600_000) } });
    createdPreviews.add(preview.id);
    await expect(uploadPose(preview.id, await image("#0000ff"), ADMIN)).rejects.toThrow("betaald");
  });
});

describe("comparing pose attempts", () => {
  it("keeps every attempt, approves the chosen one and cleans up the rest once the model is approved", async () => {
    const previewId = await paidPreview();
    await generatePose(previewId);
    await generatePose(previewId);
    await uploadPose(previewId, await image("#123456"), ADMIN);

    let preview = await loadPreview(previewId);
    expect(preview.status).toBe("POSE_READY");
    expect(preview.poseAttempts).toBe(2); // the upload doesn't count
    expect(preview.poseCandidates.map((candidate) => candidate.source)).toEqual(["GENERATED", "GENERATED", "UPLOADED"]);
    for (const candidate of preview.poseCandidates) expect(storage.objects.has(candidate.key)).toBe(true);
    expect(preview.poseImageKey).toBe(preview.poseCandidates[2].key); // the newest is the current one

    const detail = await getPreviewForAdmin(previewId);
    expect(detail?.poseCandidates.map((candidate) => candidate.label)).toEqual(["Poging 1", "Poging 2", "Eigen pose"]);
    expect(detail?.poseAttemptsLeft).toBe(MAX_POSE_ATTEMPTS - 2);

    // The first attempt was the best: Meshy gets exactly that image.
    const [first, second, upload] = preview.poseCandidates;
    await approvePoseCandidate(previewId, first.id, ADMIN);
    preview = await loadPreview(previewId);
    expect(preview.status).toBe("GENERATING_MODEL");
    expect(preview.poseImageKey).toBe(first.key);
    expect(meshy.images).toEqual(["generated pose 1"]);
    expect(preview.poseCandidates.find((candidate) => candidate.id === first.id)).toMatchObject({ approvedBy: ADMIN });
    expect(preview.poseCandidates.find((candidate) => candidate.id === second.id)?.approvedAt).toBeNull();

    // Model done (Meshy is mocked) and approved: only the chosen pose stays.
    await prisma.preview.update({ where: { id: previewId }, data: { status: "MODEL_READY", animalType: "HOND" } });
    await approvePreview(previewId);
    preview = await loadPreview(previewId);
    expect(preview.poseCandidates.map((candidate) => candidate.id)).toEqual([first.id]);
    expect(storage.objects.has(first.key)).toBe(true);
    expect(storage.objects.has(second.key)).toBe(false);
    expect(storage.objects.has(upload.key)).toBe(false);
    await expect(uploadPose(previewId, await image("#654321"), ADMIN)).rejects.toThrow("ligt vast");
  });

  it("refuses a pose of another preview and approving while no model can be made", async () => {
    const previewId = await paidPreview();
    const other = await paidPreview();
    await generatePose(other);
    const [candidate] = (await loadPreview(other)).poseCandidates;
    await expect(approvePoseCandidate(previewId, candidate.id, ADMIN)).rejects.toThrow();

    await prisma.preview.update({ where: { id: other }, data: { status: "GENERATING_MODEL" } });
    await expect(approvePoseCandidate(other, candidate.id, ADMIN)).rejects.toThrow("GENERATING_MODEL");
  });

  it("allows a limited number of own uploads, apart from the attempts", async () => {
    const previewId = await paidPreview();
    for (let i = 0; i < MAX_UPLOADED_POSES; i++) await uploadPose(previewId, await image("#abcdef"), ADMIN);
    await expect(uploadPose(previewId, await image("#abcdef"), ADMIN)).rejects.toThrow(`Maximum ${MAX_UPLOADED_POSES}`);
    expect((await loadPreview(previewId)).poseAttempts).toBe(0);
    await generatePose(previewId); // attempts are still all there
    expect((await loadPreview(previewId)).poseCandidates).toHaveLength(MAX_UPLOADED_POSES + 1);
  });
});

describe("a model from several views of the same pose", () => {
  /** A paid preview with an uploaded pose per color, oldest first. */
  async function previewWithViews(colors: string[]) {
    const previewId = await paidPreview();
    for (const color of colors) await uploadPose(previewId, await image(color), ADMIN);
    return { previewId, candidates: (await loadPreview(previewId)).poseCandidates };
  }

  it("sends the views to Meshy front first, and keeps exactly those once the model is approved", async () => {
    const { previewId, candidates } = await previewWithViews(["#ff0000", "#00ff00", "#0000ff"]);
    const [red, green, blue] = candidates;

    // Green is the front, then red; blue was a failed attempt.
    await approvePoseViews(previewId, [green.id, red.id], ADMIN);
    let preview = await loadPreview(previewId);
    expect(preview.status).toBe("GENERATING_MODEL");
    expect(preview.meshyTaskType).toBe("MULTI_IMAGE_TO_3D");
    expect(preview.poseImageKey).toBe(green.key);
    expect(meshy.images).toHaveLength(0);
    expect(meshy.views).toHaveLength(1);
    const colors = await Promise.all(
      meshy.views[0].map(async (view) => {
        const { dominant } = await sharp(view).stats();
        return [dominant.r > 128, dominant.g > 128, dominant.b > 128];
      }),
    );
    expect(colors).toEqual([
      [false, true, false],
      [true, false, false],
    ]);
    expect(await sharp(meshy.views[0][0]).metadata()).toMatchObject({ format: "webp" });
    const approved = preview.poseCandidates.filter((candidate) => candidate.approvedAt);
    expect(approved.map((candidate) => candidate.id).sort()).toEqual([green.id, red.id].sort());
    expect(approved[0].approvedAt).toEqual(approved[1].approvedAt);
    expect(await getPreviewForAdmin(previewId)).toMatchObject({ meshyMultiView: true });

    await prisma.preview.update({ where: { id: previewId }, data: { status: "MODEL_READY", animalType: "HOND" } });
    await approvePreview(previewId);
    preview = await loadPreview(previewId);
    expect(preview.poseCandidates.map((candidate) => candidate.id).sort()).toEqual([green.id, red.id].sort());
    expect(storage.objects.has(green.key)).toBe(true);
    expect(storage.objects.has(red.key)).toBe(true);
    expect(storage.objects.has(blue.key)).toBe(false);
  });

  it("only keeps the views of the last model, not those of an earlier attempt", async () => {
    const { previewId, candidates } = await previewWithViews(["#ff0000", "#00ff00", "#0000ff"]);
    const [red, green, blue] = candidates;
    await approvePoseViews(previewId, [red.id, green.id], ADMIN);
    await prisma.preview.update({ where: { id: previewId }, data: { status: "MODEL_READY", animalType: "HOND" } });

    // Not happy with it: one pose this time.
    await approvePoseCandidate(previewId, blue.id, ADMIN);
    expect((await loadPreview(previewId)).meshyTaskType).toBe("IMAGE_TO_3D");
    await prisma.preview.update({ where: { id: previewId }, data: { status: "MODEL_READY" } });
    await approvePreview(previewId);
    expect((await loadPreview(previewId)).poseCandidates.map((candidate) => candidate.id)).toEqual([blue.id]);
  });

  it("refuses too few or too many views, the same view twice and a pose of another preview", async () => {
    const { previewId, candidates } = await previewWithViews(["#111111", "#222222", "#333333", "#444444", "#555555"]);
    const ids = candidates.map((candidate) => candidate.id);
    await expect(approvePoseViews(previewId, ids.slice(0, 1), ADMIN)).rejects.toThrow("views");
    await expect(approvePoseViews(previewId, ids.slice(0, MAX_MESHY_VIEWS + 1), ADMIN)).rejects.toThrow("views");
    await expect(approvePoseViews(previewId, [ids[0], ids[0]], ADMIN)).rejects.toThrow("één keer");

    const other = await previewWithViews(["#666666"]);
    await expect(approvePoseViews(previewId, [ids[0], other.candidates[0].id], ADMIN)).rejects.toThrow();
    expect((await loadPreview(previewId)).status).toBe("POSE_READY");
    expect(meshy.views).toHaveLength(0);
  });
});

describe("saying you're working on a pose", () => {
  const COLLEAGUE = "Andere Admin";

  it("shows who's on it, refuses a colleague unless they take over, and can be released", async () => {
    const previewId = await paidPreview();
    await generatePose(previewId);

    const claimed = await claimPoseWork(previewId, ADMIN, { note: "zijaanzicht tekenen", takeOver: false });
    expect(claimed).toMatchObject({ by: ADMIN, note: "zijaanzicht tekenen" });
    expect((await getPreviewForAdmin(previewId))?.poseWork).toMatchObject({ by: ADMIN, note: "zijaanzicht tekenen" });
    expect((await listPreviewsForReview()).find((preview) => preview.id === previewId)?.poseWorkBy).toBe(ADMIN);

    // Claiming again yourself only changes the note, not since when.
    const again = await claimPoseWork(previewId, ADMIN, { note: null, takeOver: false });
    expect(again).toMatchObject({ by: ADMIN, note: null, since: claimed.since });

    await expect(claimPoseWork(previewId, COLLEAGUE, { takeOver: false })).rejects.toThrow(`${ADMIN} is al bezig`);
    expect(await claimPoseWork(previewId, COLLEAGUE, { takeOver: true })).toMatchObject({ by: COLLEAGUE, note: null });

    await releasePoseWork(previewId);
    expect((await getPreviewForAdmin(previewId))?.poseWork).toBeNull();
  });

  it("is a notice, not a lock, and goes away once the model is being made", async () => {
    const previewId = await paidPreview();
    await generatePose(previewId);
    await claimPoseWork(previewId, COLLEAGUE, { takeOver: false });

    // Others can still work on the pose: they're only asked about it in the backoffice.
    await uploadPose(previewId, await image("#abcdef"), ADMIN);
    expect((await loadPreview(previewId)).poseWorkBy).toBe(COLLEAGUE);

    const [first] = (await loadPreview(previewId)).poseCandidates;
    await approvePoseCandidate(previewId, first.id, ADMIN);
    const preview = await loadPreview(previewId);
    expect(preview).toMatchObject({ status: "GENERATING_MODEL", poseWorkBy: null, poseWorkSince: null, poseWorkNote: null });
    expect(await getPreviewForAdmin(previewId)).toMatchObject({ poseWork: null, canClaimPoseWork: false });
    await expect(claimPoseWork(previewId, ADMIN, { takeOver: false })).rejects.toThrow("ligt al vast");
  });
});
