import { GetObjectCommand, PutObjectCommand } from "@aws-sdk/client-s3";
import { parse } from "csv-parse";
import { s3Client } from "../config/awsClients.js";
import { getOrdersPool } from "../libs/postgres.js";
import { csvImportRepository } from "../repositories/csvImportRepository.js";

const BATCH_SIZE = 250;
const MAX_ERRORS_IN_REPORT = 1000;

const REQUIRED_COLUMNS = [
  "order_reference",
  "customer_reference",
  "order_date",
  "customer_email",
  "product_sku",
  "product_name",
  "quantity",
  "unit_price",
  "currency",
  "payment_status",
  "fulfillment_status",
];

function extractS3ObjectDetails(s3Record) {
  const bucket = s3Record.s3?.bucket?.name;
  const encodedKey = s3Record.s3?.object?.key;

  if (!bucket || !encodedKey) {
    throw new Error("Invalid S3 event: missing bucket or object key");
  }

  const key = decodeURIComponent(encodedKey.replace(/\+/g, " "));
  const match = key.match(/^orders\/imports\/([0-9a-f-]{36})\/[^/]+$/i);

  if (!match) {
    throw new Error(`Invalid CSV import S3 key: ${key}`);
  }

  return { bucket, key, importId: match[1] };
}

function validateRow(row, sourceRowNumber) {
  const errors = [];

  for (const column of REQUIRED_COLUMNS) {
    if (!row[column]?.trim()) {
      errors.push(`${column} is required`);
    }
  }

  const quantity = Number(row.quantity);
  const unitPrice = Number(row.unit_price);

  if (!Number.isInteger(quantity) || quantity <= 0) {
    errors.push("quantity must be a positive integer");
  }

  if (
    !/^\d+(\.\d{1,2})?$/.test(row.unit_price ?? "") ||
    !Number.isFinite(unitPrice) ||
    unitPrice > 9999999999.99
  ) {
    errors.push(
      "unit_price must be a non-negative number with at most 2 decimal places",
    );
  }

  if (
    row.customer_email &&
    !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(row.customer_email)
  ) {
    errors.push("customer_email is invalid");
  }

  if (row.order_date && !/^\d{4}-\d{2}-\d{2}$/.test(row.order_date)) {
    errors.push("order_date must use YYYY-MM-DD format");
  } else if (row.order_date) {
    const date = new Date(`${row.order_date}T00:00:00.000Z`);

    if (
      Number.isNaN(date.getTime()) ||
      date.toISOString().slice(0, 10) !== row.order_date
    ) {
      errors.push("order_date is not a valid calendar date");
    }
  }

  if (row.currency && !/^[A-Za-z]{3}$/.test(row.currency)) {
    errors.push("currency must contain exactly 3 letters");
  }

  if (row.order_reference?.length > 50) {
    errors.push("order_reference cannot exceed 50 characters");
  }

  if (row.customer_reference?.length > 50) {
    errors.push("customer_reference cannot exceed 50 characters");
  }

  if (row.product_sku?.length > 50) {
    errors.push("product_sku cannot exceed 50 characters");
  }

  if (row.payment_status?.length > 20) {
    errors.push("payment_status cannot exceed 20 characters");
  }

  if (row.fulfillment_status?.length > 30) {
    errors.push("fulfillment_status cannot exceed 30 characters");
  }

  if (errors.length > 0) {
    return {
      valid: false,
      error: {
        source_row_number: sourceRowNumber,
        order_reference: row.order_reference || null,
        errors,
      },
    };
  }

  return {
    valid: true,
    data: {
      ...row,
      order_date: row.order_date,
      quantity,
      unit_price: unitPrice,
      currency: row.currency.toUpperCase(),
      payment_status: row.payment_status.toUpperCase(),
      fulfillment_status: row.fulfillment_status.toUpperCase(),
      source_row_number: sourceRowNumber,
    },
  };
}

async function saveErrorReport(bucket, importId, errors, errorsTruncated) {
  if (errors.length === 0) return null;

  const key = `orders/imports/${importId}/errors.json`;

  await s3Client.send(
    new PutObjectCommand({
      Bucket: bucket,
      Key: key,
      Body: JSON.stringify({ errorsTruncated, errors }),
      ContentType: "application/json",
    }),
  );

  return key;
}

async function processImport({ bucket, key, importId, pool }) {
  const job = await csvImportRepository.getImportJob(pool, importId);

  if (!job) {
    throw new Error(`Import job not found: ${importId}`);
  }

  if (["COMPLETED", "COMPLETED_WITH_ERRORS"].includes(job.status)) {
    console.log("Import already completed", { importId });
    return;
  }

  const object = await s3Client.send(
    new GetObjectCommand({
      Bucket: bucket,
      Key: key,
    }),
  );

  if (!object.Body) {
    throw new Error("S3 returned an empty object body");
  }

  const parser = parse({
    columns: true,
    bom: true,
    skip_empty_lines: true,
    trim: true,
    info: true,
  });

  const csvStream = object.Body.pipe(parser);

  let totalRecords = 0;
  let validRecords = 0;
  let invalidRecords = 0;

  let batch = [];
  const errors = [];
  let errorsTruncated = false;

  const addError = (error) => {
    invalidRecords++;

    if (errors.length < MAX_ERRORS_IN_REPORT) {
      errors.push(error);
    } else {
      errorsTruncated = true;
    }
  };

  const flushBatch = async () => {
    if (batch.length === 0) return;

    const result = await csvImportRepository.insertBatch(pool, importId, batch);

    validRecords += result.validRecords;

    for (const rejected of result.rejectedRows) {
      addError(rejected);
    }

    batch = [];
  };

  for await (const item of csvStream) {
    const { record, info } = item;
    const sourceRowNumber = info.lines;

    totalRecords++;

    const result = validateRow(record, sourceRowNumber);

    if (!result.valid) {
      addError(result.error);
      continue;
    }

    batch.push(result.data);

    if (batch.length >= BATCH_SIZE) {
      await flushBatch();
    }
  }

  await flushBatch();

  if (totalRecords === 0) {
    throw new Error("CSV file contains no data records");
  }

  const errorReportS3Key = await saveErrorReport(
    bucket,
    importId,
    errors,
    errorsTruncated,
  );

  const summary = await csvImportRepository.completeImportJob(pool, importId, {
    totalRecords,
    validRecords,
    invalidRecords,
    errorReportS3Key,
  });

  console.log("CSV import completed", summary);
}

export const handler = async (event) => {
  const pool = getOrdersPool();

  for (const sqsRecord of event.Records ?? []) {
    const s3Event = JSON.parse(sqsRecord.body);

    if (s3Event.Event === "s3:TestEvent") {
      console.log("Ignoring S3 test event");
      continue;
    }

    if (!Array.isArray(s3Event.Records)) {
      throw new Error("Invalid S3 notification message");
    }

    for (const s3Record of s3Event.Records) {
      const details = extractS3ObjectDetails(s3Record);

      if (details.bucket !== process.env.AVATAR_BUCKET) {
        throw new Error("Unexpected S3 bucket in import event");
      }

      console.log("Starting CSV import", details);

      try {
        await csvImportRepository.markImportProcessing(pool, details.importId);

        await processImport({
          ...details,
          pool,
        });
      } catch (error) {
        await csvImportRepository.failImportJob(
          pool,
          details.importId,
          error.message,
        );

        console.error("CSV import failed", {
          importId: details.importId,
          message: error.message,
        });

        // Throwing lets SQS retry the message and eventually use the DLQ.
        throw error;
      }
    }
  }
};
