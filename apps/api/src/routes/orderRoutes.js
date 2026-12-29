import express from "express";
import {
  handleLockDailyOrders,
  handleGetPrepSheet,
  handleGetMyOrders,
  handleGetRunnerList,
  handleMarkOrderDelivered,
  handleGetKitchenEarnings,
  handleTriggerRainHoliday,
} from "../controllers/orderController.js";
import { protect, allowRoles } from "../middlewares/authMiddleware.js";

const router = express.Router();

// Kitchen Admin operations
router.post(
  "/lock",
  protect,
  allowRoles("KITCHEN_ADMIN"),
  handleLockDailyOrders,
);
router.post(
  "/rain-holiday",
  protect,
  allowRoles("KITCHEN_ADMIN"),
  handleTriggerRainHoliday,
);
router.get(
  "/earnings",
  protect,
  allowRoles("KITCHEN_ADMIN"),
  handleGetKitchenEarnings,
);

// Kitchen Admin & Kitchen Staff (view-only)
router.get(
  "/prep-sheet",
  protect,
  allowRoles("KITCHEN_ADMIN", "KITCHEN_STAFF"),
  handleGetPrepSheet,
);

// Runner & Kitchen Admin delivery routes
router.get(
  "/runner-list",
  protect,
  allowRoles("RUNNER", "KITCHEN_ADMIN"),
  handleGetRunnerList,
);
router.patch(
  "/:id/deliver",
  protect,
  allowRoles("RUNNER", "KITCHEN_ADMIN"),
  handleMarkOrderDelivered,
);

// Customer order history
router.get("/my", protect, allowRoles("CUSTOMER"), handleGetMyOrders);

export default router;
