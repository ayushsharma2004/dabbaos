import { z } from "zod";
import pool from "../config/db.js";
import { getTenantById } from "../models/tenantModel.js";
import { getTodayIST, getCutoffDate, formatIST } from "../utils/cutoff.js";
import {
  getKitchenPrepSheet,
  getCustomerOrders,
  getRunnerDeliveryList,
  markOrderDelivered,
  getKitchenEarnings,
} from "../models/orderModel.js";

const VALID_SLOTS = ["MORNING", "AFTERNOON", "EVENING", "NIGHT"];

const lockOrdersSchema = z.object({
  service_date: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, "service_date must be in YYYY-MM-DD format"),
  meal_slot: z.enum(VALID_SLOTS),
});

// 1. Kitchen Admin locks daily orders for a date + slot (deducts credits for non-skipped subs)
export async function handleLockDailyOrders(req, res, next) {
  const parsed = lockOrdersSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({
      success: false,
      message: parsed.error.issues[0].message,
    });
  }

  const { service_date, meal_slot } = parsed.data;
  const tenantId = req.user.tenant_id;

  const tenant = await getTenantById(tenantId);
  if (!tenant || tenant.is_closed) {
    return res.status(404).json({
      success: false,
      message: "Active kitchen not found",
    });
  }

  if (!tenant.meal_timings || !tenant.meal_timings[meal_slot]) {
    return res.status(400).json({
      success: false,
      message: `Your kitchen does not offer ${meal_slot} meals`,
    });
  }

  // Guard 1: Cannot lock past dates
  if (service_date < getTodayIST()) {
    return res.status(400).json({
      success: false,
      message: `Cannot lock orders for a past date (${service_date})`,
    });
  }

  // Guard 2: Cannot lock BEFORE the customer skip cutoff has passed
  const deliveryTime = tenant.meal_timings[meal_slot];
  const cutoff = getCutoffDate(service_date, deliveryTime, meal_slot);

  if (new Date() < cutoff) {
    return res.status(400).json({
      success: false,
      message: `Too early to lock ${meal_slot} for ${service_date}. Customers can still skip until ${formatIST(cutoff)} IST.`,
    });
  }

  // Guard 3: Cannot lock if this date/slot is a declared Planned Holiday
  const holidayCheck = await pool.query(
    `SELECT reason FROM kitchen_holidays
     WHERE tenant_id = $1
       AND holiday_date = $2::date
       AND (meal_slot = 'ALL' OR meal_slot = $3)
     LIMIT 1`,
    [tenantId, service_date, meal_slot],
  );

  if (holidayCheck.rows.length > 0) {
    return res.status(400).json({
      success: false,
      message: `Cannot lock orders: ${service_date} (${meal_slot}) is a declared Kitchen Holiday (${holidayCheck.rows[0].reason}).`,
    });
  }

  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    // Fetch all eligible ACTIVE subscriptions not yet locked for this date
    const eligible = await client.query(
      `SELECT
         s.id AS subscription_id,
         s.user_id AS customer_id,
         s.plan_id,
         s.dietary_pref,
         s.delivery_address,
         s.remaining_meals,
         s.unit_price_paise,
         o.is_skipped,
         o.extra_note
       FROM subscriptions s
       LEFT JOIN meal_overrides o
         ON o.subscription_id = s.id AND o.service_date = $3::date
       WHERE s.tenant_id = $1
         AND s.meal_slot = $2
         AND s.status = 'ACTIVE'
         AND s.remaining_meals > 0
         AND s.start_date <= $3::date
         AND s.expires_at >= $3::date
         AND NOT EXISTS (
           SELECT 1 FROM daily_orders d
           WHERE d.subscription_id = s.id AND d.service_date = $3::date
         )
       FOR UPDATE OF s`,
      [tenantId, meal_slot, service_date],
    );

    let lockedCount = 0;
    let skippedCount = 0;

    for (const row of eligible.rows) {
      if (row.is_skipped === true) {
        // Customer skipped before cutoff -> record SKIPPED, 0 credits deducted
        await client.query(
          `INSERT INTO daily_orders
             (tenant_id, subscription_id, customer_id, plan_id, service_date, meal_slot, status, dietary_pref, delivery_address, extra_note, unit_price_paise)
           VALUES ($1, $2, $3, $4, $5::date, $6, 'SKIPPED', $7, $8, NULL, $9)`,
          [
            tenantId,
            row.subscription_id,
            row.customer_id,
            row.plan_id,
            service_date,
            meal_slot,
            row.dietary_pref,
            row.delivery_address,
            row.unit_price_paise,
          ],
        );
        skippedCount++;
      } else {
        // Lock meal for cooking & deduct 1 meal credit
        await client.query(
          `INSERT INTO daily_orders
             (tenant_id, subscription_id, customer_id, plan_id, service_date, meal_slot, status, dietary_pref, delivery_address, extra_note, unit_price_paise)
           VALUES ($1, $2, $3, $4, $5::date, $6, 'LOCKED', $7, $8, $9, $10)`,
          [
            tenantId,
            row.subscription_id,
            row.customer_id,
            row.plan_id,
            service_date,
            meal_slot,
            row.dietary_pref,
            row.delivery_address,
            row.extra_note || null,
            row.unit_price_paise,
          ],
        );

        await client.query(
          `UPDATE subscriptions
           SET
             remaining_meals = remaining_meals - 1,
             status = CASE WHEN remaining_meals - 1 = 0 THEN 'EXPIRED' ELSE 'ACTIVE' END
           WHERE id = $1`,
          [row.subscription_id],
        );
        lockedCount++;
      }
    }

    await client.query("COMMIT");

    res.status(200).json({
      success: true,
      message:
        lockedCount === 0 && skippedCount === 0
          ? `All eligible ${meal_slot} orders for ${service_date} are already locked (or no active subscribers).`
          : `Locked ${lockedCount} order(s) to cook and recorded ${skippedCount} skip(s) for ${service_date} (${meal_slot}).`,
      data: {
        service_date,
        meal_slot,
        newly_locked: lockedCount,
        newly_skipped: skippedCount,
      },
    });
  } catch (error) {
    await client.query("ROLLBACK");
    next(error);
  } finally {
    client.release();
  }
}

// 2. Kitchen Admin & Kitchen Staff (view-only) fetch the Cooking & Packing Prep Sheet
export async function handleGetPrepSheet(req, res, next) {
  try {
    const serviceDate = req.query.date ? String(req.query.date) : null;
    const mealSlot = req.query.slot
      ? String(req.query.slot).toUpperCase()
      : null;

    if (!serviceDate || !/^\d{4}-\d{2}-\d{2}$/.test(serviceDate)) {
      return res.status(400).json({
        success: false,
        message:
          "Provide a valid date query param in YYYY-MM-DD format (e.g. ?date=2026-12-28&slot=MORNING)",
      });
    }

    if (!mealSlot || !VALID_SLOTS.includes(mealSlot)) {
      return res.status(400).json({
        success: false,
        message: `Provide a valid slot query param: ${VALID_SLOTS.join(", ")}`,
      });
    }

    const prepSheet = await getKitchenPrepSheet(
      req.user.tenant_id,
      serviceDate,
      mealSlot,
    );

    res.status(200).json({
      success: true,
      service_date: serviceDate,
      meal_slot: mealSlot,
      data: prepSheet,
    });
  } catch (error) {
    next(error);
  }
}

// 3. Customer views their own locked, skipped, and delivered meal history
export async function handleGetMyOrders(req, res, next) {
  try {
    const orders = await getCustomerOrders(req.user.id);
    res.status(200).json({
      success: true,
      count: orders.length,
      data: orders,
    });
  } catch (error) {
    next(error);
  }
}

// 4. Runner & Kitchen Admin view pending & completed deliveries for a date + slot
export async function handleGetRunnerList(req, res, next) {
  try {
    const serviceDate = req.query.date ? String(req.query.date) : null;
    const mealSlot = req.query.slot
      ? String(req.query.slot).toUpperCase()
      : null;

    if (!serviceDate || !/^\d{4}-\d{2}-\d{2}$/.test(serviceDate)) {
      return res.status(400).json({
        success: false,
        message: "Provide a valid date query param in YYYY-MM-DD format",
      });
    }

    if (!mealSlot || !VALID_SLOTS.includes(mealSlot)) {
      return res.status(400).json({
        success: false,
        message: `Provide a valid slot query param: ${VALID_SLOTS.join(", ")}`,
      });
    }

    const orders = await getRunnerDeliveryList(
      req.user.tenant_id,
      serviceDate,
      mealSlot,
    );

    const pendingCount = orders.filter((o) => o.status === "LOCKED").length;
    const deliveredCount = orders.filter(
      (o) => o.status === "DELIVERED",
    ).length;

    res.status(200).json({
      success: true,
      service_date: serviceDate,
      meal_slot: mealSlot,
      summary: {
        total: orders.length,
        pending: pendingCount,
        delivered: deliveredCount,
      },
      data: orders,
    });
  } catch (error) {
    next(error);
  }
}

// 5. Runner (or Kitchen Admin) marks a LOCKED dabba as DELIVERED
export async function handleMarkOrderDelivered(req, res, next) {
  try {
    const updated = await markOrderDelivered(
      req.params.id,
      req.user.tenant_id,
      req.user.id,
    );

    if (!updated) {
      return res.status(404).json({
        success: false,
        message:
          "Locked order not found in your kitchen (it may already be delivered or cancelled)",
      });
    }

    res.status(200).json({
      success: true,
      message: "Dabba marked as delivered",
      data: updated,
    });
  } catch (error) {
    if (error.code === "22P02") {
      return res.status(400).json({
        success: false,
        message: "Invalid order ID format",
      });
    }
    next(error);
  }
}

// 6. Kitchen Admin views Earned-Per-Delivery payout totals
export async function handleGetKitchenEarnings(req, res, next) {
  try {
    const earnings = await getKitchenEarnings(req.user.tenant_id);
    res.status(200).json({
      success: true,
      data: earnings,
    });
  } catch (error) {
    next(error);
  }
}

// 7. Kitchen Admin triggers Mumbai Rain Holiday (refunds +1 meal & +1 expiry day to LOCKED orders)
export async function handleTriggerRainHoliday(req, res, next) {
  const parsed = lockOrdersSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({
      success: false,
      message: parsed.error.issues[0].message,
    });
  }

  const { service_date, meal_slot } = parsed.data;
  const tenantId = req.user.tenant_id;

  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    // Lock all undelivered LOCKED orders for this kitchen + date + slot
    const lockedOrders = await client.query(
      `SELECT id, subscription_id
       FROM daily_orders
       WHERE tenant_id = $1
         AND service_date = $2::date
         AND meal_slot = $3
         AND status = 'LOCKED'
       FOR UPDATE`,
      [tenantId, service_date, meal_slot],
    );

    if (lockedOrders.rows.length === 0) {
      await client.query("ROLLBACK");
      return res.status(400).json({
        success: false,
        message: `No undelivered LOCKED ${meal_slot} orders found for ${service_date}`,
      });
    }

    for (const order of lockedOrders.rows) {
      // 1. Mark order as RAIN_CANCELLED so kitchen is not paid for an undelivered dabba
      await client.query(
        `UPDATE daily_orders
         SET status = 'RAIN_CANCELLED', payout_status = 'REFUNDED'
         WHERE id = $1`,
        [order.id],
      );

      // 2. Refund +1 meal and push expires_at forward by +1 day
      // Safely reactivates the subscription if that meal was their very last credit
      await client.query(
        `UPDATE subscriptions s
         SET
           remaining_meals = s.remaining_meals + 1,
           expires_at = s.expires_at + 1,
           status = CASE
             WHEN s.status = 'EXPIRED'
               AND NOT EXISTS (
                 SELECT 1 FROM subscriptions s2
                 WHERE s2.user_id = s.user_id
                   AND s2.meal_slot = s.meal_slot
                   AND s2.status = 'ACTIVE'
               )
             THEN 'ACTIVE'
             ELSE s.status
           END
         WHERE s.id = $1`,
        [order.subscription_id],
      );
    }

    await client.query("COMMIT");

    res.status(200).json({
      success: true,
      message: `Rain Holiday triggered for ${service_date} (${meal_slot}). Refunded +1 meal credit and extended expiry by +1 day for ${lockedOrders.rows.length} customer(s).`,
      data: {
        service_date,
        meal_slot,
        affected_orders: lockedOrders.rows.length,
      },
    });
  } catch (error) {
    await client.query("ROLLBACK");
    next(error);
  } finally {
    client.release();
  }
}
