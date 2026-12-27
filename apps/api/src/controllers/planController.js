import { z } from "zod";
import { getTenantById } from "../models/tenantModel.js";
import {
  createPlan,
  getPlansByTenant,
  deactivatePlan,
} from "../models/planModel.js";

const VALID_SLOTS = ["MORNING", "AFTERNOON", "EVENING", "NIGHT"];

const createPlanSchema = z.object({
  name: z.string().trim().min(2, "Plan name must be at least 2 characters"),
  meal_slots: z
    .array(z.enum(VALID_SLOTS))
    .min(1, "Select at least 1 meal slot")
    .max(4, "A plan can have at most 4 meal slots"),
  meals_per_slot: z.number().int().min(1).max(90),
  validity_days: z
    .number()
    .int()
    .min(1, "Validity must be at least 1 day")
    .max(180)
    .default(45),
  price_rupees: z.number().positive("Price must be greater than 0"),
  max_capacity: z.number().int().min(1).max(1000),
  dietary_pref: z.enum(["VEG", "JAIN", "NO_ONION_GARLIC"]).default("VEG"),
  is_trial: z.boolean().default(false),
});

export async function handleCreatePlan(req, res, next) {
  try {
    const parsed = createPlanSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({
        success: false,
        message: parsed.error.issues[0].message,
      });
    }

    const {
      name,
      meal_slots,
      meals_per_slot,
      price_rupees,
      max_capacity,
      dietary_pref,
      is_trial,
      validity_days,
    } = parsed.data;

    // Prevent duplicate slots like ["MORNING", "MORNING"]
    const uniqueSlots = [...new Set(meal_slots)];
    if (uniqueSlots.length !== meal_slots.length) {
      return res.status(400).json({
        success: false,
        message: "meal_slots cannot contain duplicate slots",
      });
    }

    // Keep slots in clean chronological order: MORNING -> AFTERNOON -> EVENING -> NIGHT
    const sortedSlots = VALID_SLOTS.filter((slot) =>
      uniqueSlots.includes(slot),
    );

    // Verify this kitchen actually offers ALL requested slots
    const tenant = await getTenantById(req.user.tenant_id);
    if (!tenant) {
      return res.status(404).json({
        success: false,
        message: "Kitchen not found",
      });
    }

    const offeredSlots = Object.keys(tenant.meal_timings || {});
    const unsupportedSlots = sortedSlots.filter(
      (slot) => !offeredSlots.includes(slot),
    );

    if (unsupportedSlots.length > 0) {
      return res.status(400).json({
        success: false,
        message: `Your kitchen does not offer: ${unsupportedSlots.join(", ")}. Available slots: ${offeredSlots.join(", ")}`,
      });
    }

    const price_paise = Math.round(price_rupees * 100);

    const plan = await createPlan({
      tenant_id: req.user.tenant_id,
      name,
      meal_slots: sortedSlots,
      meals_per_slot,
      price_paise,
      max_capacity,
      dietary_pref,
      is_trial,
      validity_days,
    });

    res.status(201).json({
      success: true,
      message: "Subscription plan created successfully",
      data: plan,
    });
  } catch (error) {
    if (error.code === "23505") {
      return res.status(409).json({
        success: false,
        message: "You already have a plan with this name",
      });
    }
    next(error);
  }
}

export async function handleGetKitchenPlans(req, res, next) {
  try {
    const { tenantId } = req.params;
    const slot = req.query.slot ? String(req.query.slot).toUpperCase() : null;

    if (slot && !VALID_SLOTS.includes(slot)) {
      return res.status(400).json({
        success: false,
        message: `Invalid slot. Use one of: ${VALID_SLOTS.join(", ")}`,
      });
    }

    const plans = await getPlansByTenant(tenantId, slot);

    res.status(200).json({
      success: true,
      count: plans.length,
      data: plans,
    });
  } catch (error) {
    if (error.code === "22P02") {
      return res.status(400).json({
        success: false,
        message: "Invalid kitchen ID format",
      });
    }
    next(error);
  }
}

export async function handleDeactivatePlan(req, res, next) {
  try {
    const plan = await deactivatePlan(req.params.id, req.user.tenant_id);

    if (!plan) {
      return res.status(404).json({
        success: false,
        message: "Plan not found in your kitchen",
      });
    }

    res.status(200).json({
      success: true,
      message: "Plan deactivated successfully",
      data: plan,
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
