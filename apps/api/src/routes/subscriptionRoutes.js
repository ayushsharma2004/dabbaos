import express from "express";
import {
  handleSubscribe,
  handleGetMySubscriptions,
  handleGetMyWallet,
  handleCancelSubscription,
  handleGetKitchenSubscriptions,
} from "../controllers/subscriptionController.js";
import { protect, allowRoles } from "../middlewares/authMiddleware.js";

const router = express.Router();

// Customer routes
router.post("/", protect, allowRoles("CUSTOMER"), handleSubscribe);
router.get("/my", protect, allowRoles("CUSTOMER"), handleGetMySubscriptions);
router.get("/wallet", protect, allowRoles("CUSTOMER"), handleGetMyWallet);
router.patch(
  "/:id/cancel",
  protect,
  allowRoles("CUSTOMER"),
  handleCancelSubscription,
);

// Kitchen Admin + Kitchen Staff (view-only)
router.get(
  "/kitchen",
  protect,
  allowRoles("KITCHEN_ADMIN", "KITCHEN_STAFF"),
  handleGetKitchenSubscriptions,
);

export default router;
