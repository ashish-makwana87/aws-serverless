export const csvImportRepository = {
  async createImportJob(pool, {
    id,
    originalFilename,
    s3Bucket,
    s3Key,
  }) {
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
};