import { csvImportService } from "../../config/container.js";
import { created } from "../../utils/response.js";

export const createCsvImportController = async (event) => {
  const result = await csvImportService.createImport(
    event.validatedBody,
  );

  return created(result);
};