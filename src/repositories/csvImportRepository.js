export const csvImportRepository = {
  async createImportJob(pool, { id, originalFilename, s3Bucket, s3Key }) {
    const result = await pool.query(
      `INSERT INTO csv_import_jobs
        (id, original_filename, s3_bucket, s3_key)
       VALUES ($1, $2, $3, $4)
       RETURNING
         id,
         status,
         original_filename,
         s3_bucket,
         s3_key,
         created_at`,
      [id, originalFilename, s3Bucket, s3Key],
    );

    return result.rows[0];
  },

  async markImportProcessing(pool, importId) {
    const result = await pool.query(
      `UPDATE csv_import_jobs
       SET status = 'PROCESSING',
           started_at = COALESCE(started_at, NOW())
       WHERE id = $1
         AND status IN ('AWAITING_UPLOAD', 'QUEUED')
       RETURNING id`,
      [importId],
    );

    return result.rowCount > 0;
  },

  async getImportJob(pool, importId) {
    const result = await pool.query(
      `SELECT id, status, s3_bucket, s3_key
       FROM csv_import_jobs
       WHERE id = $1`,
      [importId],
    );

    return result.rows[0] ?? null;
  },

  async insertBatch(pool, importId, rows) {
    const client = await pool.connect();

    try {
      await client.query("BEGIN");

      // Insert each unique order reference only once in this batch.
      const uniqueOrders = new Map();

      for (const row of rows) {
        if (!uniqueOrders.has(row.order_reference)) {
          uniqueOrders.set(row.order_reference, row);
        }
      }

      const orders = [...uniqueOrders.values()];
      const orderValues = [];
      const orderPlaceholders = orders.map((order, index) => {
        const offset = index * 7;

        orderValues.push(
          order.order_reference,
          order.customer_reference,
          order.customer_email,
          order.order_date,
          order.currency,
          order.payment_status,
          order.fulfillment_status,
        );

        return `(
          $${offset + 1}, $${offset + 2}, $${offset + 3},
          $${offset + 4}, $${offset + 5}, $${offset + 6},
          $${offset + 7}
        )`;
      });

      await client.query(
        `INSERT INTO csv_orders (
          order_reference,
          customer_reference,
          customer_email,
          order_date,
          currency,
          payment_status,
          fulfillment_status
        )
        VALUES ${orderPlaceholders.join(",")}
        ON CONFLICT (order_reference) DO NOTHING`,
        orderValues,
      );

      const references = orders.map((order) => order.order_reference);

      const existingOrders = await client.query(
        `SELECT
          id,
          order_reference,
          customer_reference,
          customer_email,
          order_date::text AS order_date,
          currency,
          payment_status,
          fulfillment_status
         FROM csv_orders
         WHERE order_reference = ANY($1::varchar[])`,
        [references],
      );

      const orderMap = new Map(
        existingOrders.rows.map((order) => [order.order_reference, order]),
      );

      const validRows = [];
      const rejectedRows = [];

      for (const row of rows) {
        const existing = orderMap.get(row.order_reference);

        const matches =
          existing &&
          existing.customer_reference === row.customer_reference &&
          existing.customer_email.toLowerCase() ===
            row.customer_email.toLowerCase() &&
          existing.order_date === row.order_date &&
          existing.currency === row.currency &&
          existing.payment_status === row.payment_status &&
          existing.fulfillment_status === row.fulfillment_status;

        if (!matches) {
          rejectedRows.push({
            source_row_number: row.source_row_number,
            order_reference: row.order_reference,
            errors: [
              "Order reference already exists with different order details.",
            ],
          });

          continue;
        }

        validRows.push({
          ...row,
          order_id: existing.id,
        });
      }

      let insertedRecords = 0;

      if (validRows.length > 0) {
        const itemValues = [];

        const itemPlaceholders = validRows.map((row, index) => {
          const offset = index * 7;

          itemValues.push(
            row.order_id,
            importId,
            row.source_row_number,
            row.product_sku,
            row.product_name,
            row.quantity,
            row.unit_price,
          );

          return `(
            $${offset + 1}, $${offset + 2}, $${offset + 3},
            $${offset + 4}, $${offset + 5}, $${offset + 6},
            $${offset + 7}
          )`;
        });

        const result = await client.query(
          `INSERT INTO csv_order_items (
            order_id,
            import_job_id,
            source_row_number,
            product_sku,
            product_name,
            quantity,
            unit_price
          )
          VALUES ${itemPlaceholders.join(",")}
          ON CONFLICT (import_job_id, source_row_number) DO NOTHING`,
          itemValues,
        );

        insertedRecords = result.rowCount;
      }

      await client.query("COMMIT");

      return {
        validRecords: validRows.length,
        insertedRecords,
        rejectedRows,
      };
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  },

  async completeImportJob(
    pool,
    importId,
    { totalRecords, validRecords, invalidRecords, errorReportS3Key },
  ) {
    const result = await pool.query(
      `UPDATE csv_import_jobs
       SET status = $2,
           total_records = $3,
           valid_records = $4,
           invalid_records = $5,
           inserted_records = (
             SELECT COUNT(*)
             FROM csv_order_items
             WHERE import_job_id = $1
           ),
           error_report_s3_key = $6,
           error_message = NULL,
           completed_at = NOW()
       WHERE id = $1
       RETURNING id, status, total_records, valid_records,
                 invalid_records, inserted_records,
                 error_report_s3_key, completed_at`,
      [
        importId,
        invalidRecords > 0 ? "COMPLETED_WITH_ERRORS" : "COMPLETED",
        totalRecords,
        validRecords,
        invalidRecords,
        errorReportS3Key,
      ],
    );

    return result.rows[0];
  },

  async failImportJob(pool, importId, message) {
    await pool.query(
      `UPDATE csv_import_jobs
       SET status = 'FAILED',
           error_message = $2
       WHERE id = $1`,
      [importId, message.slice(0, 2000)],
    );
  },
};
