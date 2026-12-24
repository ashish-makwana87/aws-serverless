import { z } from "zod";

export const createCsvImportSchema = z.object({
  originalFilename: z
    .string()
    .trim()
    .min(1)
    .max(255)
    .refine(
      (filename) => filename.toLowerCase().endsWith(".csv"),
      "File must have a .csv extension",
    ),

  contentType: z
    .string()
    .trim()
    .refine(
      (type) =>
        ["text/csv", "application/vnd.ms-excel"].includes(
          type.toLowerCase(),
        ),
      "Only CSV files are allowed",
    ),
});

