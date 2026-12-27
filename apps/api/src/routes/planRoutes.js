import express from "express";
import {
  handleCreatePlan,
  handleGetKitchenPlans,
  handleDeactivatePlan,
} from "../controllers/planController.js";
import { protect, allowRoles } from "../middlewares/authMiddleware.js";

const router = express.Router();

// Public: customers browse a kitchen's active plans
router.get("/tenant/:tenantId", handleGetKitchenPlans);

// Kitchen Admin only: create or deactivate own plans
router.post(
  "/create-plan",
  protect,
  allowRoles("KITCHEN_ADMIN"),
  handleCreatePlan,
);
router.patch(
  "/:id/deactivate",
  protect,
  allowRoles("KITCHEN_ADMIN"),
  handleDeactivatePlan,
);

export default router;
