import pool from "../config/db.js";

export async function getKitchenPrepSheet(tenantId, serviceDate, mealSlot) {
  // 1. Cooking Summary: total tiffins grouped by Plan + Dish + Dietary Preference
  const cookingSummary = await pool.query(
    `SELECT
       p.id AS plan_id,
       p.name AS plan_name,
       COALESCE(m.title, 'Menu not set for this day') AS dish_title,
       m.description AS dish_description,
       d.dietary_pref,
       COUNT(*)::int AS tiffin_count
     FROM daily_orders d
     JOIN plans p ON p.id = d.plan_id
     LEFT JOIN menu_items m
       ON m.plan_id = d.plan_id
       AND m.meal_slot = d.meal_slot
       AND m.day_of_week = EXTRACT(ISODOW FROM d.service_date)::int
     WHERE d.tenant_id = $1
       AND d.service_date = $2::date
       AND d.meal_slot = $3
       AND d.status IN ('LOCKED', 'DELIVERED')
     GROUP BY p.id, p.name, m.title, m.description, d.dietary_pref
     ORDER BY p.name ASC, d.dietary_pref ASC`,
    [tenantId, serviceDate, mealSlot],
  );

  // 2. Packing List: individual dabba labels for kitchen staff & runners
  const packingList = await pool.query(
    `SELECT
       d.id AS order_id,
       d.status,
       d.dietary_pref,
       d.delivery_address,
       d.extra_note,
       u.name AS customer_name,
       u.phone AS customer_phone,
       p.name AS plan_name,
       COALESCE(m.title, 'Menu not set for this day') AS dish_title
     FROM daily_orders d
     JOIN users u ON u.id = d.customer_id
     JOIN plans p ON p.id = d.plan_id
     LEFT JOIN menu_items m
       ON m.plan_id = d.plan_id
       AND m.meal_slot = d.meal_slot
       AND m.day_of_week = EXTRACT(ISODOW FROM d.service_date)::int
     WHERE d.tenant_id = $1
       AND d.service_date = $2::date
       AND d.meal_slot = $3
       AND d.status IN ('LOCKED', 'DELIVERED')
     ORDER BY p.name ASC, d.dietary_pref ASC, u.name ASC`,
    [tenantId, serviceDate, mealSlot],
  );

  // 3. How many subscribers skipped this slot
  const skippedResult = await pool.query(
    `SELECT COUNT(*)::int AS skipped_count
     FROM daily_orders
     WHERE tenant_id = $1
       AND service_date = $2::date
       AND meal_slot = $3
       AND status = 'SKIPPED'`,
    [tenantId, serviceDate, mealSlot],
  );

  return {
    total_to_cook: packingList.rows.length,
    skipped_count: skippedResult.rows[0].skipped_count,
    cooking_summary: cookingSummary.rows,
    packing_list: packingList.rows,
  };
}

export async function getCustomerOrders(userId) {
  const result = await pool.query(
    `SELECT
       d.id,
       d.subscription_id,
       d.service_date::text AS service_date,
       d.meal_slot,
       d.status,
       d.dietary_pref,
       d.extra_note,
       d.delivered_at,
       t.name AS kitchen_name,
       p.name AS plan_name,
       COALESCE(m.title, 'Menu not set') AS dish_title
     FROM daily_orders d
     JOIN tenants t ON t.id = d.tenant_id
     JOIN plans p ON p.id = d.plan_id
     LEFT JOIN menu_items m
       ON m.plan_id = d.plan_id
       AND m.meal_slot = d.meal_slot
       AND m.day_of_week = EXTRACT(ISODOW FROM d.service_date)::int
     WHERE d.customer_id = $1
     ORDER BY d.service_date DESC, d.meal_slot ASC`,
    [userId],
  );
  return result.rows;
}

export async function getRunnerDeliveryList(tenantId, serviceDate, mealSlot) {
  const result = await pool.query(
    `SELECT
       d.id AS order_id,
       d.status,
       d.dietary_pref,
       d.delivery_address,
       d.extra_note,
       d.delivered_at,
       u.name AS customer_name,
       u.phone AS customer_phone,
       p.name AS plan_name,
       r.name AS delivered_by
     FROM daily_orders d
     JOIN users u ON u.id = d.customer_id
     JOIN plans p ON p.id = d.plan_id
     LEFT JOIN users r ON r.id = d.runner_id
     WHERE d.tenant_id = $1
       AND d.service_date = $2::date
       AND d.meal_slot = $3
       AND d.status IN ('LOCKED', 'DELIVERED')
     ORDER BY
       CASE WHEN d.status = 'LOCKED' THEN 0 ELSE 1 END,
       u.name ASC`,
    [tenantId, serviceDate, mealSlot],
  );
  return result.rows;
}

export async function markOrderDelivered(orderId, tenantId, runnerId) {
  const result = await pool.query(
    `UPDATE daily_orders
     SET
       status = 'DELIVERED',
       runner_id = $3,
       delivered_at = NOW()
     WHERE id = $1
       AND tenant_id = $2
       AND status = 'LOCKED'
     RETURNING
       id,
       service_date::text AS service_date,
       meal_slot,
       status,
       runner_id,
       unit_price_paise,
       payout_status,
       delivered_at`,
    [orderId, tenantId, runnerId],
  );
  return result.rows[0] || null;
}

export async function getKitchenEarnings(tenantId) {
  const summaryResult = await pool.query(
    `SELECT
       COUNT(*)::int AS delivered_orders_count,
       COALESCE(SUM(unit_price_paise) FILTER (WHERE payout_status = 'UNPAID'), 0)::int AS unpaid_earnings_paise,
       COALESCE(SUM(unit_price_paise) FILTER (WHERE payout_status = 'PAID'), 0)::int AS paid_earnings_paise,
       COALESCE(SUM(unit_price_paise), 0)::int AS total_earned_paise
     FROM daily_orders
     WHERE tenant_id = $1 AND status = 'DELIVERED'`,
    [tenantId],
  );

  const dailyBreakdown = await pool.query(
    `SELECT
       service_date::text AS service_date,
       meal_slot,
       COUNT(*)::int AS delivered_count,
       SUM(unit_price_paise)::int AS earned_paise
     FROM daily_orders
     WHERE tenant_id = $1 AND status = 'DELIVERED'
     GROUP BY service_date, meal_slot
     ORDER BY service_date DESC, meal_slot ASC
     LIMIT 30`,
    [tenantId],
  );

  const summary = summaryResult.rows[0];

  return {
    delivered_orders_count: summary.delivered_orders_count,
    unpaid_earnings_paise: summary.unpaid_earnings_paise,
    unpaid_earnings_rupees: Number(
      (summary.unpaid_earnings_paise / 100).toFixed(2),
    ),
    paid_earnings_paise: summary.paid_earnings_paise,
    paid_earnings_rupees: Number(
      (summary.paid_earnings_paise / 100).toFixed(2),
    ),
    total_earned_paise: summary.total_earned_paise,
    total_earned_rupees: Number((summary.total_earned_paise / 100).toFixed(2)),
    daily_breakdown: dailyBreakdown.rows,
  };
}
