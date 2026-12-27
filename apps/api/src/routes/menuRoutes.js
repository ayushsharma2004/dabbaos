import express from "express";
import {
  handleUpsertMenuItem,
  handleGetPlanMenu,
  handleDeleteMenuItem,
} from "../controllers/menuController.js";
import { protect, allowRoles } from "../middlewares/authMiddleware.js";

const router = express.Router();

// Public: customers view a specific plan's Mon-Sun menu
router.get("/plan/:planId", handleGetPlanMenu);

// Kitchen Admin only
router.put("/", protect, allowRoles("KITCHEN_ADMIN"), handleUpsertMenuItem);
router.delete(
  "/:id",
  protect,
  allowRoles("KITCHEN_ADMIN"),
  handleDeleteMenuItem,
);

export default router;
