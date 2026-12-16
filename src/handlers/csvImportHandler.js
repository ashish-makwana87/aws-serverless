
import { getOrdersPool } from "../libs/postgres.js";
import { csvImportRepository } from "../repositories/csvImportRepository.js";

function extractS3ObjectDetails(s3Record) {
  const bucket = s3Record.s3?.bucket?.name;
  const encodedKey = s3Record.s3?.object?.key;

  if (!bucket || !encodedKey) {
    throw new Error("Invalid S3 event: missing bucket or object key");
  }

  // S3 notification keys are URL encoded.
  const key = decodeURIComponent(
    encodedKey.replace(/\+/g, " "),
  );

  // Expected key:
  // orders/imports/{importId}/{filename}.csv
  const match = key.match(
    /^orders\/imports\/([0-9a-f-]{36})\/[^/]+$/i,
  );

  if (!match) {
    throw new Error(`Invalid CSV import S3 key: ${key}`);
  }

  return {
    bucket,
    key,
    importId: match[1],
  };
}

export const handler = async (event) => {
  for (const sqsRecord of event.Records ?? []) {
    // SQS message body contains the S3 notification JSON.
    const s3Event = JSON.parse(sqsRecord.body);

    // Ignore the test event AWS can send when configuring notifications.
    if (s3Event.Event === "s3:TestEvent") {
      console.log("Ignoring S3 test event");
      continue;
    }

    if (!Array.isArray(s3Event.Records)) {
      throw new Error("Invalid S3 notification message");
    }

    for (const s3Record of s3Event.Records) {
      const { bucket, key, importId } =
        extractS3ObjectDetails(s3Record);

      console.log("CSV import upload event received", {
        importId,
        bucket,
        key,
      });

      const updated =
        await csvImportRepository.markImportProcessing(
          getOrdersPool(),
          importId,
        );

      if (!updated) {
        console.log("CSV import already processing or completed", {
          importId,
        });

        continue;
      }

      console.log("CSV import status updated to PROCESSING", {
        importId,
      });
    }
  }
};
