import bcrypt from "bcryptjs";
import { z } from "zod";
import pool from "../config/db.js";
import {
  getAllTenants,
  getTenantById,
  getTenantBySlug,
} from "../models/tenantModel.js";
import { createUser } from "../models/userModel.js";
import { setAuthCookie } from "./authController.js";
import { getTodayIST } from "../utils/cutoff.js";

const VALID_SLOTS = ["MORNING", "AFTERNOON", "EVENING", "NIGHT"];

const registerKitchenSchema = z.object({
  // Kitchen details
  kitchen_name: z.string().trim().min(2, "Kitchen name is required"),
  area: z.string().trim().min(2, "Area is required"),
  fssai_number: z.string().trim().min(5, "Valid FSSAI number is required"),
  delivery_times: z
    .array(
      z
        .string()
        .regex(
          /^([01]\d|2[0-3]):[0-5]\d$/,
          "Use 24-hour HH:MM format (e.g. 08:30)",
        ),
    )
    .min(1, "Select at least 1 meal timing")
    .max(4, "A kitchen can offer at most 4 meal timings"),
  // Owner login details
  owner_name: z.string().trim().min(2, "Owner name is required"),
  owner_phone: z.string().trim().min(10, "Valid owner phone is required"),
  owner_email: z
    .string()
    .trim()
    .toLowerCase()
    .email("Valid owner email is required"),
  password: z.string().min(6, "Password must be at least 6 characters"),
});

const addStaffSchema = z.object({
  name: z.string().trim().min(2, "Staff name is required"),
  phone: z.string().trim().min(10, "Valid phone number is required"),
  email: z.string().trim().toLowerCase().email("Valid email is required"),
  password: z.string().min(6, "Password must be at least 6 characters"),
  role: z.enum(["RUNNER", "KITCHEN_STAFF", "KITCHEN_ADMIN"]).default("RUNNER"),
});

function getSlotFromTime(timeStr) {
  const hour = Number(timeStr.split(":")[0]);
  if (hour >= 5 && hour <= 11) return "MORNING";
  if (hour >= 12 && hour <= 16) return "AFTERNOON";
  if (hour >= 17 && hour <= 19) return "EVENING";
  if (hour >= 20 && hour <= 23) return "NIGHT";
  return null;
}

function buildMealTimings(deliveryTimes) {
  const mealTimings = {};
  for (const time of deliveryTimes) {
    const slot = getSlotFromTime(time);
    if (!slot) {
      return {
        error: `Invalid time "${time}". Must be between 05:00 and 23:59`,
      };
    }
    if (mealTimings[slot]) {
      return {
        error: `Duplicate ${slot} slot: already set to ${mealTimings[slot]}`,
      };
    }
    mealTimings[slot] = time;
  }
  return { data: mealTimings };
}

const updateMealTimingsSchema = z.object({
  delivery_times: z
    .array(
      z
        .string()
        .regex(
          /^([01]\d|2[0-3]):[0-5]\d$/,
          "Use 24-hour HH:MM format (e.g. 08:30, 20:30)",
        ),
    )
    .min(1, "Keep at least 1 meal timing")
    .max(4, "A kitchen can offer at most 4 meal timings"),
});

const declareHolidaySchema = z.object({
  holiday_date: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, "holiday_date must be in YYYY-MM-DD format"),
  meal_slot: z
    .enum(["ALL", "MORNING", "AFTERNOON", "EVENING", "NIGHT"])
    .default("ALL"),
  reason: z.string().trim().min(2, "Provide a short reason").max(150),
});

async function generateUniqueSlug(name) {
  const baseSlug = name
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9\s-]/g, "")
    .replace(/\s+/g, "-")
    .replace(/-+/g, "-");

  const existing = await getTenantBySlug(baseSlug);
  if (!existing) return baseSlug;

  const suffix = Math.random().toString(36).slice(2, 6);
  return `${baseSlug}-${suffix}`;
}

// 1. Kitchen Owner Onboarding (Creates Tenant + KITCHEN_ADMIN User together)
export async function handleRegisterKitchen(req, res, next) {
  const parsed = registerKitchenSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({
      success: false,
      message: parsed.error.issues[0].message,
    });
  }

  const data = parsed.data;
  const timingResult = buildMealTimings(data.delivery_times);
  if (timingResult.error) {
    return res
      .status(400)
      .json({ success: false, message: timingResult.error });
  }

  const slug = await generateUniqueSlug(data.kitchen_name);
  const password_hash = await bcrypt.hash(data.password, 10);

  // Use one dedicated connection for BEGIN / COMMIT
  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    const tenantResult = await client.query(
      `INSERT INTO tenants (name, slug, area, fssai_number, meal_timings)
       VALUES ($1, $2, $3, $4, $5::jsonb)
       RETURNING *`,
      [
        data.kitchen_name,
        slug,
        data.area,
        data.fssai_number,
        JSON.stringify(timingResult.data),
      ],
    );
    const tenant = tenantResult.rows[0];

    const ownerResult = await client.query(
      `INSERT INTO users (tenant_id, name, phone, email, password_hash, role)
       VALUES ($1, $2, $3, $4, $5, 'KITCHEN_ADMIN')
       RETURNING id, tenant_id, name, phone, email, role, created_at`,
      [
        tenant.id,
        data.owner_name,
        data.owner_phone,
        data.owner_email,
        password_hash,
      ],
    );
    const owner = ownerResult.rows[0];

    await client.query("COMMIT");

    setAuthCookie(res, owner);

    res.status(201).json({
      success: true,
      message: "Kitchen and owner account created successfully",
      data: { tenant, owner },
    });
  } catch (error) {
    await client.query("ROLLBACK");
    if (error.code === "23505") {
      return res.status(409).json({
        success: false,
        message: "FSSAI number or owner email is already registered",
      });
    }
    next(error);
  } finally {
    client.release();
  }
}

// 2. Kitchen Owner Adds a Runner or Staff Member (Protected)
export async function handleAddStaff(req, res, next) {
  try {
    const parsed = addStaffSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({
        success: false,
        message: parsed.error.issues[0].message,
      });
    }

    const { name, phone, email, password, role } = parsed.data;
    const password_hash = await bcrypt.hash(password, 10);

    // tenant_id comes ONLY from the logged-in Kitchen Admin's JWT
    const staff = await createUser({
      tenant_id: req.user.tenant_id,
      name,
      phone,
      email,
      password_hash,
      role,
      dietary_pref: "VEG",
    });

    res.status(201).json({
      success: true,
      message: `${role} added to your kitchen`,
      data: staff,
    });
  } catch (error) {
    if (error.code === "23505") {
      return res.status(409).json({
        success: false,
        message: "A user with this email already exists",
      });
    }
    next(error);
  }
}

// 3. Public Kitchen Listing (with optional ?slot=NIGHT filter)
export async function handleGetTenants(req, res, next) {
  try {
    const slot = req.query.slot ? String(req.query.slot).toUpperCase() : null;
    if (slot && !VALID_SLOTS.includes(slot)) {
      return res.status(400).json({
        success: false,
        message: `Invalid slot. Use one of: ${VALID_SLOTS.join(", ")}`,
      });
    }

    const tenants = await getAllTenants(slot);
    res.status(200).json({
      success: true,
      count: tenants.length,
      data: tenants,
    });
  } catch (error) {
    next(error);
  }
}

// 4. Public Single Kitchen Storefront
export async function handleGetTenantBySlug(req, res, next) {
  try {
    const tenant = await getTenantBySlug(req.params.slug.toLowerCase());
    if (!tenant) {
      return res.status(404).json({
        success: false,
        message: "Kitchen not found",
      });
    }
    res.status(200).json({ success: true, data: tenant });
  } catch (error) {
    next(error);
  }
}

export async function handleUpdateMealTimings(req, res, next) {
  const parsed = updateMealTimingsSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({
      success: false,
      message: parsed.error.issues[0].message,
    });
  }

  const timingResult = buildMealTimings(parsed.data.delivery_times);
  if (timingResult.error) {
    return res
      .status(400)
      .json({ success: false, message: timingResult.error });
  }

  const newTimings = timingResult.data;
  const tenantId = req.user.tenant_id;

  const client = await pool.connect();
  try {
    const tenant = await getTenantById(tenantId);
    if (!tenant) {
      return res
        .status(404)
        .json({ success: false, message: "Kitchen not found" });
    }

    // Find which slots Sunita is trying to remove
    const oldSlots = Object.keys(tenant.meal_timings || {});
    const removedSlots = oldSlots.filter((slot) => !newTimings[slot]);

    if (removedSlots.length > 0) {
      // Block removal if customers still have ACTIVE subscriptions in those slots
      const activeSubs = await client.query(
        `SELECT meal_slot, COUNT(*)::int AS count
         FROM subscriptions
         WHERE tenant_id = $1 AND meal_slot = ANY($2::text[]) AND status = 'ACTIVE'
         GROUP BY meal_slot`,
        [tenantId, removedSlots],
      );

      if (activeSubs.rows.length > 0) {
        const blocked = activeSubs.rows
          .map((r) => `${r.meal_slot} (${r.count} active)`)
          .join(", ");
        return res.status(400).json({
          success: false,
          message: `Cannot remove slot(s) with active subscribers: ${blocked}. Deactivate those plans first and wait for current subscriptions to finish.`,
        });
      }
    }

    await client.query("BEGIN");

    const updated = await client.query(
      `UPDATE tenants
       SET meal_timings = $1::jsonb
       WHERE id = $2
       RETURNING *`,
      [JSON.stringify(newTimings), tenantId],
    );

    // Automatically soft-delete any plans tied to the removed slots
    if (removedSlots.length > 0) {
      await client.query(
        `UPDATE plans
         SET is_active = FALSE
         WHERE tenant_id = $1 AND meal_slots && $2::text[]`,
        [tenantId, removedSlots],
      );
    }

    await client.query("COMMIT");

    res.status(200).json({
      success: true,
      message: "Meal timings updated successfully",
      data: updated.rows[0],
    });
  } catch (error) {
    await client.query("ROLLBACK");
    next(error);
  } finally {
    client.release();
  }
}

// Graceful Kitchen Closure: cancels active subs & refunds ONLY undelivered meals to customer wallets
export async function handleCloseKitchen(req, res, next) {
  const tenantId = req.user.tenant_id;
  const client = await pool.connect();

  try {
    await client.query("BEGIN");

    const tenantResult = await client.query(
      `SELECT id, name, is_closed FROM tenants WHERE id = $1 FOR UPDATE`,
      [tenantId],
    );
    const tenant = tenantResult.rows[0];

    if (!tenant) {
      await client.query("ROLLBACK");
      return res
        .status(404)
        .json({ success: false, message: "Kitchen not found" });
    }

    if (tenant.is_closed) {
      await client.query("ROLLBACK");
      return res
        .status(400)
        .json({ success: false, message: "Kitchen is already closed" });
    }

    // 1. Mark kitchen closed and deactivate all plans
    await client.query(`UPDATE tenants SET is_closed = TRUE WHERE id = $1`, [
      tenantId,
    ]);
    await client.query(
      `UPDATE plans SET is_active = FALSE WHERE tenant_id = $1`,
      [tenantId],
    );

    // 2. Lock all active subscriptions and refund undelivered meals
    const activeSubs = await client.query(
      `SELECT id, user_id, meal_slot, remaining_meals, unit_price_paise
       FROM subscriptions
       WHERE tenant_id = $1 AND status = 'ACTIVE'
       FOR UPDATE`,
      [tenantId],
    );

    let totalRefundedPaise = 0;

    for (const sub of activeSubs.rows) {
      const refundPaise = sub.remaining_meals * sub.unit_price_paise;
      totalRefundedPaise += refundPaise;

      await client.query(
        `UPDATE subscriptions
         SET status = 'CANCELLED', remaining_meals = 0
         WHERE id = $1`,
        [sub.id],
      );

      if (refundPaise > 0) {
        await client.query(
          `UPDATE users
           SET wallet_balance_paise = wallet_balance_paise + $1
           WHERE id = $2`,
          [refundPaise, sub.user_id],
        );

        await client.query(
          `INSERT INTO wallet_transactions (user_id, subscription_id, amount_paise, reason, note)
           VALUES ($1, $2, $3, 'KITCHEN_CLOSURE_REFUND', $4)`,
          [
            sub.user_id,
            sub.id,
            refundPaise,
            `${tenant.name} closed: refunded ${sub.remaining_meals} undelivered ${sub.meal_slot} meal(s)`,
          ],
        );
      }
    }

    await client.query("COMMIT");

    res.status(200).json({
      success: true,
      message: `${tenant.name} has been closed. All undelivered meals were refunded to customer wallets; delivered meals settle after the 48-hour verification window.`,
      data: {
        cancelled_subscriptions: activeSubs.rows.length,
        total_refunded_paise: totalRefundedPaise,
        total_refunded_rupees: Number((totalRefundedPaise / 100).toFixed(2)),
      },
    });
  } catch (error) {
    await client.query("ROLLBACK");
    next(error);
  } finally {
    client.release();
  }
}

// Kitchen Admin declares a planned holiday in advance
export async function handleDeclareHoliday(req, res, next) {
  const parsed = declareHolidaySchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({
      success: false,
      message: parsed.error.issues[0].message,
    });
  }

  const { holiday_date, meal_slot, reason } = parsed.data;
  const tenantId = req.user.tenant_id;

  if (holiday_date < getTodayIST()) {
    return res.status(400).json({
      success: false,
      message: "Cannot declare a holiday for a past date",
    });
  }

  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    // 1. Block if orders are already locked for that date/slot (use Rain Holiday instead)
    const lockedCheck = await client.query(
      `SELECT COUNT(*)::int AS count
       FROM daily_orders
       WHERE tenant_id = $1
         AND service_date = $2::date
         AND ($3 = 'ALL' OR meal_slot = $3)
         AND status IN ('LOCKED', 'DELIVERED')`,
      [tenantId, holiday_date, meal_slot],
    );

    if (lockedCheck.rows[0].count > 0) {
      await client.query("ROLLBACK");
      return res.status(409).json({
        success: false,
        message:
          "Orders are already locked or delivered for this date/slot. Use POST /api/orders/rain-holiday instead to cancel and refund.",
      });
    }

    // 2. Prevent overlapping ALL + specific slot holidays on the same date
    const overlapCheck = await client.query(
      `SELECT meal_slot FROM kitchen_holidays
       WHERE tenant_id = $1
         AND holiday_date = $2::date
         AND (meal_slot = 'ALL' OR $3 = 'ALL' OR meal_slot = $3)`,
      [tenantId, holiday_date, meal_slot],
    );

    if (overlapCheck.rows.length > 0) {
      await client.query("ROLLBACK");
      return res.status(409).json({
        success: false,
        message: `A holiday is already declared on ${holiday_date} for slot: ${overlapCheck.rows[0].meal_slot}`,
      });
    }

    // 3. Save the planned holiday
    const holidayResult = await client.query(
      `INSERT INTO kitchen_holidays (tenant_id, holiday_date, meal_slot, reason)
       VALUES ($1, $2::date, $3, $4)
       RETURNING id, tenant_id, holiday_date::text AS holiday_date, meal_slot, reason, created_at`,
      [tenantId, holiday_date, meal_slot, reason],
    );

    // 4. Push expires_at forward by +1 day for all affected ACTIVE subscriptions
    const extended = await client.query(
      `UPDATE subscriptions
       SET expires_at = expires_at + 1
       WHERE tenant_id = $1
         AND status = 'ACTIVE'
         AND start_date <= $2::date
         AND expires_at >= $2::date
         AND ($3 = 'ALL' OR meal_slot = $3)
       RETURNING id`,
      [tenantId, holiday_date, meal_slot],
    );

    await client.query("COMMIT");

    res.status(201).json({
      success: true,
      message: `Holiday declared for ${holiday_date} (${meal_slot}). Extended expiry by +1 day for ${extended.rows.length} active subscription(s).`,
      data: {
        holiday: holidayResult.rows[0],
        extended_subscriptions_count: extended.rows.length,
      },
    });
  } catch (error) {
    await client.query("ROLLBACK");
    next(error);
  } finally {
    client.release();
  }
}

// Public: customers & staff view a kitchen's upcoming planned holidays
export async function handleGetKitchenHolidays(req, res, next) {
  try {
    const result = await pool.query(
      `SELECT id, holiday_date::text AS holiday_date, meal_slot, reason, created_at
       FROM kitchen_holidays
       WHERE tenant_id = $1 AND holiday_date >= $2::date
       ORDER BY holiday_date ASC, meal_slot ASC`,
      [req.params.tenantId, getTodayIST()],
    );

    res.status(200).json({
      success: true,
      count: result.rows.length,
      data: result.rows,
    });
  } catch (error) {
    if (error.code === "22P02") {
      return res
        .status(400)
        .json({ success: false, message: "Invalid kitchen ID format" });
    }
    next(error);
  }
}
