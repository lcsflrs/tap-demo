CREATE TYPE "partner"."WorkerRole" AS ENUM ('READER', 'MOUNTER', 'CASHIER', 'MANAGER', 'DOORMAN');

CREATE TYPE "partner"."WorkerAccessStatus" AS ENUM ('INACTIVE', 'ACTIVE');

CREATE TABLE "partner"."OperationWorker" (
    "id" TEXT NOT NULL,
    "operationId" TEXT NOT NULL,
    "authSubjectId" TEXT NOT NULL,
    "role" "partner"."WorkerRole" NOT NULL,
    "accessStatus" "partner"."WorkerAccessStatus" NOT NULL DEFAULT 'INACTIVE',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "OperationWorker_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "OperationWorker_operationId_idx" ON "partner"."OperationWorker"("operationId");

ALTER TABLE "partner"."OperationWorker" ADD CONSTRAINT "OperationWorker_operationId_fkey"
    FOREIGN KEY ("operationId") REFERENCES "partner"."Operation"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
