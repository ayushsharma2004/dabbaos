import { z } from "zod";
import pool from "../config/db.js";
import { getCutoffDate, formatIST } from "../utils/cutoff.js";
import {
  getSubscriptionWithKitchen,
  isOrderAlreadyLocked,
  upsertMealOverride,
  getCustomerOverrides,
} from "../models/overrideModel.js";

const overrideSchema = z.object({
  subscription_id: z.string().uuid("Valid subscription_id is required"),
  service_date: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, "service_date must be in YYYY-MM-DD format"),
  is_skipped: z.boolean(),
  extra_note: z
    .string()
    .trim()
    .max(150, "Note must be under 150 characters")
    .optional()
    .default(""),
});

// 1. Customer skips or un-skips a specific date's dabba before cutoff
export async function handleSetMealOverride(req, res, next) {
  try {
    const parsed = overrideSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({
        success: false,
        message: parsed.error.issues[0].message,
      });
    }

    const { subscription_id, service_date, is_skipped, extra_note } =
      parsed.data;

    // Verify subscription belongs to logged-in customer and is ACTIVE
    const sub = await getSubscriptionWithKitchen(subscription_id, req.user.id);
    if (!sub) {
      return res.status(404).json({
        success: false,
        message: "Subscription not found",
      });
    }

    if (sub.status !== "ACTIVE") {
      return res.status(400).json({
        success: false,
        message: `Cannot modify meals on a ${sub.status} subscription`,
      });
    }

    // Ensure the requested date falls inside the subscription's validity window
    if (service_date < sub.start_date || service_date > sub.expires_at) {
      return res.status(400).json({
        success: false,
        message: `Date must be between your start date (${sub.start_date}) and expiry date (${sub.expires_at})`,
      });
    }

    // Block changes if the kitchen has already locked orders for this date
    const lockedOrder = await isOrderAlreadyLocked(
      subscription_id,
      service_date,
    );
    if (lockedOrder) {
      return res.status(409).json({
        success: false,
        message: `Your ${sub.meal_slot} order for ${service_date} is already ${lockedOrder.status} and cannot be changed`,
      });
    }

    // Inform customer if the kitchen already declared a holiday for this date/slot
    const holidayCheck = await pool.query(
      `SELECT reason FROM kitchen_holidays
       WHERE tenant_id = $1
         AND holiday_date = $2::date
         AND (meal_slot = 'ALL' OR meal_slot = $3)
       LIMIT 1`,
      [sub.tenant_id, service_date, sub.meal_slot],
    );

    if (holidayCheck.rows.length > 0) {
      return res.status(400).json({
        success: false,
        message: `${sub.kitchen_name} is closed on ${service_date} (${holidayCheck.rows[0].reason}). No meal credit will be deducted.`,
      });
    }

    // Enforce IST cutoff rule
    const deliveryTime = sub.meal_timings?.[sub.meal_slot] || "12:00";
    const cutoff = getCutoffDate(service_date, deliveryTime, sub.meal_slot);

    if (new Date() > cutoff) {
      return res.status(400).json({
        success: false,
        message: `Cutoff passed (${formatIST(cutoff)} IST). You can no longer change your ${sub.meal_slot} meal for ${service_date}.`,
      });
    }

    const override = await upsertMealOverride({
      tenant_id: sub.tenant_id,
      subscription_id: sub.id,
      user_id: req.user.id,
      service_date,
      is_skipped,
      extra_note: is_skipped ? "" : extra_note,
    });

    res.status(200).json({
      success: true,
      message: is_skipped
        ? `${sub.meal_slot} meal skipped for ${service_date}. No credit will be deducted.`
        : `${sub.meal_slot} meal confirmed for ${service_date}.`,
      data: override,
    });
  } catch (error) {
    next(error);
  }
}

// 2. Customer views all their upcoming skips & delivery notes
export async function handleGetMyOverrides(req, res, next) {
  try {
    const overrides = await getCustomerOverrides(req.user.id);
    res.status(200).json({
      success: true,
      count: overrides.length,
      data: overrides,
    });
  } catch (error) {
    next(error);
  }
}
