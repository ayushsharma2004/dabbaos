import express from "express";
import {
  handleRegisterKitchen,
  handleAddStaff,
  handleUpdateMealTimings,
  handleCloseKitchen,
  handleDeclareHoliday,
  handleGetKitchenHolidays,
  handleGetTenants,
  handleGetTenantBySlug,
} from "../controllers/tenantController.js";
import { protect, allowRoles } from "../middlewares/authMiddleware.js";

const router = express.Router();

// Public routes
router.post("/register", handleRegisterKitchen);
router.get("/", handleGetTenants);

router.post(
  "/holidays",
  protect,
  allowRoles("KITCHEN_ADMIN"),
  handleDeclareHoliday,
);
router.get("/:tenantId/holidays", handleGetKitchenHolidays);

router.get("/:slug", handleGetTenantBySlug);

// Kitchen Admin only
router.post("/staff", protect, allowRoles("KITCHEN_ADMIN"), handleAddStaff);
router.patch(
  "/meal-timings",
  protect,
  allowRoles("KITCHEN_ADMIN"),
  handleUpdateMealTimings,
);
router.post("/close", protect, allowRoles("KITCHEN_ADMIN"), handleCloseKitchen);

export default router;
