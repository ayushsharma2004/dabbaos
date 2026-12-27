import crypto from "crypto";
import { z } from "zod";
import pool from "../config/db.js";
import {
  getCustomerSubscriptions,
  getKitchenSubscriptions,
  cancelCustomerSubscription,
  getCustomerWallet,
} from "../models/subscriptionModel.js";

const VALID_SLOTS = ["MORNING", "AFTERNOON", "EVENING", "NIGHT"];
const VALID_STATUSES = ["ACTIVE", "PAUSED", "EXPIRED", "CANCELLED"];

const subscribeSchema = z.object({
  plan_id: z.string().uuid("Valid plan_id is required"),
  delivery_address: z
    .string()
    .trim()
    .min(5, "Please enter a complete delivery address"),
  // Note: kept open during dev so you can test past start_date expiry easily
  start_date: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, "start_date must be in YYYY-MM-DD format")
    .optional(),
  use_wallet: z.boolean().default(false),
});

// Option 2 Helper: Converts overdue ACTIVE subscriptions into Rupee Wallet credit
async function expireOverdueSubscriptionsForUser(client, userId) {
  const overdue = await client.query(
    `SELECT id, meal_slot, remaining_meals, unit_price_paise
     FROM subscriptions
     WHERE user_id = $1 AND status = 'ACTIVE' AND expires_at < CURRENT_DATE
     FOR UPDATE`,
    [userId],
  );

  if (overdue.rows.length === 0) return [];

  const converted = [];

  for (const sub of overdue.rows) {
    const refundPaise = sub.remaining_meals * sub.unit_price_paise;

    await client.query(
      `UPDATE subscriptions
       SET status = 'EXPIRED', remaining_meals = 0
       WHERE id = $1`,
      [sub.id],
    );

    if (refundPaise > 0) {
      await client.query(
        `UPDATE users
         SET wallet_balance_paise = wallet_balance_paise + $1
         WHERE id = $2`,
        [refundPaise, userId],
      );

      await client.query(
        `INSERT INTO wallet_transactions (user_id, subscription_id, amount_paise, reason, note)
         VALUES ($1, $2, $3, 'EXPIRY_CONVERSION', $4)`,
        [
          userId,
          sub.id,
          refundPaise,
          `Plan expired: converted ${sub.remaining_meals} unused ${sub.meal_slot} meal(s) into wallet rupees`,
        ],
      );
    }

    converted.push({
      subscription_id: sub.id,
      meal_slot: sub.meal_slot,
      unused_meals: sub.remaining_meals,
      credited_paise: refundPaise,
    });
  }

  return converted;
}

// 1. Customer subscribes (1-click Full-Day or Single-Slot + optional Wallet deduction)
export async function handleSubscribe(req, res, next) {
  const parsed = subscribeSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({
      success: false,
      message: parsed.error.issues[0].message,
    });
  }

  const { plan_id, delivery_address, start_date, use_wallet } = parsed.data;
  const userId = req.user.id;

  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    // Lock plan row & check if kitchen is still open
    const planResult = await client.query(
      `SELECT p.*, t.is_closed AS kitchen_is_closed
       FROM plans p
       JOIN tenants t ON t.id = p.tenant_id
       WHERE p.id = $1
       FOR UPDATE OF p`,
      [plan_id],
    );
    const plan = planResult.rows[0];

    if (!plan) {
      await client.query("ROLLBACK");
      return res.status(404).json({
        success: false,
        message: "Subscription plan not found",
      });
    }

    if (plan.kitchen_is_closed || !plan.is_active) {
      await client.query("ROLLBACK");
      return res.status(400).json({
        success: false,
        message: "This plan is no longer accepting new subscribers",
      });
    }

    // Expire any overdue subscriptions first so slots & wallet balance are up to date
    await expireOverdueSubscriptionsForUser(client, userId);

    // Check slot conflicts (enforces max 4 active slots, 1 per slot)
    const conflictResult = await client.query(
      `SELECT meal_slot
       FROM subscriptions
       WHERE user_id = $1 AND status = 'ACTIVE' AND meal_slot = ANY($2::text[])`,
      [userId, plan.meal_slots],
    );

    if (conflictResult.rows.length > 0) {
      const takenSlots = conflictResult.rows.map((r) => r.meal_slot).join(", ");
      await client.query("ROLLBACK");
      return res.status(409).json({
        success: false,
        message: `You already have an active subscription for: ${takenSlots}. Cancel it first before switching.`,
      });
    }

    // Check plan capacity (1 customer = 1 spot even for Full-Day combo)
    const capResult = await client.query(
      `SELECT COUNT(DISTINCT user_id)::int AS active_subscribers
       FROM subscriptions
       WHERE plan_id = $1 AND status = 'ACTIVE'`,
      [plan_id],
    );

    if (capResult.rows[0].active_subscribers >= plan.max_capacity) {
      await client.query("ROLLBACK");
      return res.status(409).json({
        success: false,
        message:
          "This plan is currently out of stock. Please try another plan or kitchen.",
      });
    }

    // Optional: Apply customer's DabbaOS Rupee Wallet balance toward this purchase
    let walletUsedPaise = 0;
    let remainingToPayPaise = plan.price_paise;

    if (use_wallet && plan.price_paise > 0) {
      const userResult = await client.query(
        `SELECT wallet_balance_paise FROM users WHERE id = $1 FOR UPDATE`,
        [userId],
      );
      const availableWallet = userResult.rows[0].wallet_balance_paise;
      walletUsedPaise = Math.min(availableWallet, plan.price_paise);
      remainingToPayPaise = plan.price_paise - walletUsedPaise;

      if (walletUsedPaise > 0) {
        await client.query(
          `UPDATE users
           SET wallet_balance_paise = wallet_balance_paise - $1
           WHERE id = $2`,
          [walletUsedPaise, userId],
        );
      }
    }

    // Snapshot exact per-meal value in paise (for Earned-Per-Delivery & Expiry Refunds)
    const totalPlanMeals = plan.meals_per_slot * plan.meal_slots.length;
    const unitPricePaise = Math.floor(plan.price_paise / totalPlanMeals);
    const groupId = crypto.randomUUID();
    const createdSubscriptions = [];

    for (const slot of plan.meal_slots) {
      const insertResult = await client.query(
        `INSERT INTO subscriptions
           (group_id, tenant_id, user_id, plan_id, meal_slot, total_meals, remaining_meals, unit_price_paise, dietary_pref, delivery_address, start_date, expires_at)
         VALUES (
           $1, $2, $3, $4, $5, $6, $6, $7, $8, $9,
           COALESCE($10::date, CURRENT_DATE),
           COALESCE($10::date, CURRENT_DATE) + $11::int
         )
         RETURNING *`,
        [
          groupId,
          plan.tenant_id,
          userId,
          plan.id,
          slot,
          plan.meals_per_slot,
          unitPricePaise,
          plan.dietary_pref,
          delivery_address,
          start_date || null,
          plan.validity_days,
        ],
      );
      createdSubscriptions.push(insertResult.rows[0]);
    }

    if (walletUsedPaise > 0) {
      await client.query(
        `INSERT INTO wallet_transactions (user_id, subscription_id, amount_paise, reason, note)
         VALUES ($1, $2, $3, 'SUBSCRIPTION_PAYMENT', $4)`,
        [
          userId,
          createdSubscriptions[0].id,
          -walletUsedPaise,
          `Used wallet balance toward "${plan.name}"`,
        ],
      );
    }

    await client.query("COMMIT");

    res.status(201).json({
      success: true,
      message: `Subscribed to "${plan.name}" (${plan.meal_slots.join(" + ")})`,
      data: {
        group_id: groupId,
        plan_name: plan.name,
        meal_slots: plan.meal_slots,
        total_meals: totalPlanMeals,
        unit_price_paise: unitPricePaise,
        payment_summary: {
          plan_price_paise: plan.price_paise,
          wallet_used_paise: walletUsedPaise,
          upi_payable_paise: remainingToPayPaise,
        },
        subscriptions: createdSubscriptions,
      },
    });
  } catch (error) {
    await client.query("ROLLBACK");
    if (error.code === "23505") {
      return res.status(409).json({
        success: false,
        message:
          "You already have an active subscription for one of these meal slots",
      });
    }
    next(error);
  } finally {
    client.release();
  }
}

// 2. Customer views own subscriptions (auto-converts any expired plans to Rupee Wallet)
export async function handleGetMySubscriptions(req, res, next) {
  const client = await pool.connect();
  let newlyExpired = [];

  try {
    await client.query("BEGIN");
    newlyExpired = await expireOverdueSubscriptionsForUser(client, req.user.id);
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    return next(error);
  } finally {
    client.release();
  }

  try {
    const [subscriptions, wallet] = await Promise.all([
      getCustomerSubscriptions(req.user.id),
      getCustomerWallet(req.user.id),
    ]);

    const activeSlots = subscriptions
      .filter((s) => s.status === "ACTIVE")
      .map((s) => s.meal_slot);

    res.status(200).json({
      success: true,
      summary: {
        active_slots_used: activeSlots.length,
        max_slots_allowed: 4,
        active_slots: activeSlots,
        wallet_balance_paise: wallet.wallet_balance_paise,
        wallet_balance_rupees: wallet.wallet_balance_rupees,
      },
      newly_expired_conversions: newlyExpired,
      data: subscriptions,
    });
  } catch (error) {
    next(error);
  }
}

// 3. Customer views Rupee Wallet balance + transaction receipts
export async function handleGetMyWallet(req, res, next) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await expireOverdueSubscriptionsForUser(client, req.user.id);
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    return next(error);
  } finally {
    client.release();
  }

  try {
    const wallet = await getCustomerWallet(req.user.id);
    res.status(200).json({
      success: true,
      data: wallet,
    });
  } catch (error) {
    next(error);
  }
}

// 4. Customer cancels an active subscription slot
export async function handleCancelSubscription(req, res, next) {
  try {
    const cancelled = await cancelCustomerSubscription(
      req.params.id,
      req.user.id,
    );

    if (!cancelled) {
      return res.status(404).json({
        success: false,
        message: "Active subscription not found",
      });
    }

    res.status(200).json({
      success: true,
      message: `${cancelled.meal_slot} subscription cancelled`,
      data: cancelled,
    });
  } catch (error) {
    if (error.code === "22P02") {
      return res.status(400).json({
        success: false,
        message: "Invalid subscription ID format",
      });
    }
    next(error);
  }
}

// 5. Kitchen Admin & Kitchen Staff (view-only) view their kitchen's subscribers
export async function handleGetKitchenSubscriptions(req, res, next) {
  try {
    const slot = req.query.slot ? String(req.query.slot).toUpperCase() : null;
    const status = req.query.status
      ? String(req.query.status).toUpperCase()
      : "ACTIVE";

    if (slot && !VALID_SLOTS.includes(slot)) {
      return res.status(400).json({
        success: false,
        message: `Invalid slot. Use one of: ${VALID_SLOTS.join(", ")}`,
      });
    }

    if (!VALID_STATUSES.includes(status)) {
      return res.status(400).json({
        success: false,
        message: `Invalid status. Use one of: ${VALID_STATUSES.join(", ")}`,
      });
    }

    const subscribers = await getKitchenSubscriptions(req.user.tenant_id, {
      slot,
      status,
    });

    res.status(200).json({
      success: true,
      count: subscribers.length,
      data: subscribers,
    });
  } catch (error) {
    next(error);
  }
}
