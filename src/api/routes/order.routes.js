import { authMiddleware } from "../middlewares/authMiddleware.js";
import { validate } from "../middlewares/validate.js";
import { createOrderSchema } from "../../validation/order.schema.js";
import { createOrderController } from "../../controllers/order/createOrderController.js";
import { createCsvImportSchema } from "../../validation/csvImport.schema.js";
import { createCsvImportController } from "../../controllers/order/createCsvImportController.js";

export const orderRoutes = {
  "/api/v1/orders": {
    POST: [
      authMiddleware,
      validate(createOrderSchema),
      createOrderController,
    ],
  },

  "/api/v1/orders/imports": {
    POST: [
      authMiddleware,
      validate(createCsvImportSchema),
      createCsvImportController,
    ],
  },
};