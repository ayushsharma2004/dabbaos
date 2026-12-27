import { z } from "zod";
import { getPlanById } from "../models/planModel.js";
import {
  upsertMenuItem,
  getMenuByPlan,
  deleteMenuItem,
} from "../models/menuModel.js";

const VALID_SLOTS = ["MORNING", "AFTERNOON", "EVENING", "NIGHT"];

const upsertMenuSchema = z.object({
  plan_id: z.string().uuid("Valid plan_id is required"),
  day_of_week: z.number().int().min(1, "1 = Mon to 7 = Sun").max(7),
  meal_slot: z.enum(VALID_SLOTS),
  title: z.string().trim().min(2, "Dish title must be at least 2 characters"),
  description: z.string().trim().max(300).optional().default(""),
  is_jain_friendly: z.boolean().default(false),
});

export async function handleUpsertMenuItem(req, res, next) {
  try {
    const parsed = upsertMenuSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({
        success: false,
        message: parsed.error.issues[0].message,
      });
    }

    const {
      plan_id,
      day_of_week,
      meal_slot,
      title,
      description,
      is_jain_friendly,
    } = parsed.data;

    // Verify the plan exists AND belongs to the logged-in Kitchen Admin
    const plan = await getPlanById(plan_id);
    if (!plan || plan.tenant_id !== req.user.tenant_id) {
      return res.status(404).json({
        success: false,
        message: "Plan not found in your kitchen",
      });
    }

    // Verify this plan actually includes the requested meal_slot
    if (!plan.meal_slots.includes(meal_slot)) {
      return res.status(400).json({
        success: false,
        message: `This plan only covers: ${plan.meal_slots.join(", ")}`,
      });
    }

    const item = await upsertMenuItem({
      tenant_id: req.user.tenant_id,
      plan_id,
      day_of_week,
      meal_slot,
      title,
      description,
      is_jain_friendly,
    });

    res.status(200).json({
      success: true,
      message: "Plan menu item saved successfully",
      data: item,
    });
  } catch (error) {
    next(error);
  }
}

export async function handleGetPlanMenu(req, res, next) {
  try {
    const { planId } = req.params;
    const slot = req.query.slot ? String(req.query.slot).toUpperCase() : null;

    if (slot && !VALID_SLOTS.includes(slot)) {
      return res.status(400).json({
        success: false,
        message: `Invalid slot. Use one of: ${VALID_SLOTS.join(", ")}`,
      });
    }

    const menu = await getMenuByPlan(planId, slot);

    res.status(200).json({
      success: true,
      count: menu.length,
      data: menu,
    });
  } catch (error) {
    if (error.code === "22P02") {
      return res.status(400).json({
        success: false,
        message: "Invalid plan ID format",
      });
    }
    next(error);
  }
}

export async function handleDeleteMenuItem(req, res, next) {
  try {
    const deleted = await deleteMenuItem(req.params.id, req.user.tenant_id);

    if (!deleted) {
      return res.status(404).json({
        success: false,
        message: "Menu item not found in your kitchen",
      });
    }

    res.status(200).json({
      success: true,
      message: "Menu item deleted successfully",
      data: deleted,
    });
  } catch (error) {
    if (error.code === "22P02") {
      return res.status(400).json({
        success: false,
        message: "Invalid menu item ID format",
      });
    }
    next(error);
  }
}
