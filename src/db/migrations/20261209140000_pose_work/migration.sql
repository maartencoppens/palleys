-- An admin can mark that they're working on a preview's pose, so a colleague doesn't start on it too. Only a notice,
-- not a lock. Additive: nobody is working on any pose yet.
ALTER TABLE "Preview" ADD COLUMN "poseWorkBy" TEXT;
ALTER TABLE "Preview" ADD COLUMN "poseWorkSince" TIMESTAMP(3);
ALTER TABLE "Preview" ADD COLUMN "poseWorkNote" TEXT;
