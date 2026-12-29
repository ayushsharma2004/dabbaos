import express from "express";
import {
  handleSetMealOverride,
  handleGetMyOverrides,
} from "../controllers/overrideController.js";
import { protect, allowRoles } from "../middlewares/authMiddleware.js";

const router = express.Router();

router.put("/", protect, allowRoles("CUSTOMER"), handleSetMealOverride);
router.get("/my", protect, allowRoles("CUSTOMER"), handleGetMyOverrides);

export default router;
