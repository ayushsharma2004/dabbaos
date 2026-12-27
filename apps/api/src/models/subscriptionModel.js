import pool from "../config/db.js";

export async function getCustomerSubscriptions(userId) {
  const result = await pool.query(
    `SELECT
       s.id,
       s.group_id,
       s.tenant_id,
       s.plan_id,
       s.meal_slot,
       s.total_meals,
       s.remaining_meals,
       s.unit_price_paise,
       s.status,
       s.dietary_pref,
       s.delivery_address,
       s.start_date,
       s.expires_at,
       s.created_at,
       t.name AS kitchen_name,
       t.slug AS kitchen_slug,
       t.area AS kitchen_area,
       t.meal_timings ->> s.meal_slot AS delivery_time,
       p.name AS plan_name,
       p.price_paise
     FROM subscriptions s
     JOIN tenants t ON t.id = s.tenant_id
     JOIN plans p ON p.id = s.plan_id
     WHERE s.user_id = $1
     ORDER BY
       CASE WHEN s.status = 'ACTIVE' THEN 0 ELSE 1 END,
       s.created_at DESC`,
    [userId],
  );
  return result.rows;
}

export async function getKitchenSubscriptions(
  tenantId,
  { slot, status = "ACTIVE" } = {},
) {
  const conditions = ["s.tenant_id = $1", "s.status = $2"];
  const values = [tenantId, status];

  if (slot) {
    values.push(slot);
    conditions.push(`s.meal_slot = $${values.length}`);
  }

  const result = await pool.query(
    `SELECT
       s.id,
       s.group_id,
       s.meal_slot,
       s.total_meals,
       s.remaining_meals,
       s.status,
       s.dietary_pref,
       s.delivery_address,
       s.start_date,
       s.expires_at,
       s.created_at,
       u.id AS customer_id,
       u.name AS customer_name,
       u.phone AS customer_phone,
       p.id AS plan_id,
       p.name AS plan_name
     FROM subscriptions s
     JOIN users u ON u.id = s.user_id
     JOIN plans p ON p.id = s.plan_id
     WHERE ${conditions.join(" AND ")}
     ORDER BY s.meal_slot ASC, s.created_at DESC`,
    values,
  );
  return result.rows;
}

export async function cancelCustomerSubscription(subscriptionId, userId) {
  const result = await pool.query(
    `UPDATE subscriptions
     SET status = 'CANCELLED'
     WHERE id = $1 AND user_id = $2 AND status = 'ACTIVE'
     RETURNING *`,
    [subscriptionId, userId],
  );
  return result.rows[0];
}

export async function getCustomerWallet(userId) {
  const userResult = await pool.query(
    `SELECT wallet_balance_paise FROM users WHERE id = $1`,
    [userId],
  );

  const txResult = await pool.query(
    `SELECT id, subscription_id, amount_paise, reason, note, created_at
     FROM wallet_transactions
     WHERE user_id = $1
     ORDER BY created_at DESC`,
    [userId],
  );

  const balancePaise = userResult.rows[0]?.wallet_balance_paise || 0;

  return {
    wallet_balance_paise: balancePaise,
    wallet_balance_rupees: Number((balancePaise / 100).toFixed(2)),
    transactions: txResult.rows,
  };
}
