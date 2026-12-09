-- Which Meshy endpoint made the model task: one pose (image-to-3d) or 2 to 4 views of the same pose
-- (multi-image-to-3d). Additive: existing previews were all made from one pose.
CREATE TYPE "MeshyTaskType" AS ENUM ('IMAGE_TO_3D', 'MULTI_IMAGE_TO_3D');

ALTER TABLE "Preview" ADD COLUMN "meshyTaskType" "MeshyTaskType" NOT NULL DEFAULT 'IMAGE_TO_3D';
