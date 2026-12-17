import { randomUUID } from "node:crypto";

export function createCsvImportService({
  csvImportRepository,
  getOrdersPool,
  s3Utils,
  bucket,
}) {
  return {
    async createImport({ originalFilename, contentType }) {
      const importId = randomUUID();

      // Remove any directory information from the supplied filename.
      const filename = originalFilename
        .replace(/\\/g, "/")
        .split("/")
        .pop()
        .replace(/[^a-zA-Z0-9._-]/g, "_");

      const s3Key = `orders/imports/${importId}/${filename}`;

      // Generate a presigned URL for direct S3 upload.
      const uploadURL = await s3Utils.generateUploadURL({
        key: s3Key,
        contentType,
      });

      // Create the import job in PostgreSQL.
      const job = await csvImportRepository.createImportJob(
        getOrdersPool(),
        {
          id: importId,
          originalFilename,
          s3Bucket: bucket,
          s3Key,
        },
      );

      return {
        importId: job.id,
        status: job.status,
        originalFilename: job.original_filename,
        uploadURL,
        s3Key: job.s3_key,
        expiresInSeconds: 60,
      };
    },
  };
}