import pool from "../config/db.js";

export async function getSubscriptionWithKitchen(subscriptionId, userId) {
  const result = await pool.query(
    `SELECT
       s.id,
       s.tenant_id,
       s.meal_slot,
       s.status,
       s.start_date::text AS start_date,
       s.expires_at::text AS expires_at,
       t.name AS kitchen_name,
       t.meal_timings
     FROM subscriptions s
     JOIN tenants t ON t.id = s.tenant_id
     WHERE s.id = $1 AND s.user_id = $2`,
    [subscriptionId, userId],
  );
  return result.rows[0];
}

export async function isOrderAlreadyLocked(subscriptionId, serviceDate) {
  const result = await pool.query(
    `SELECT id, status
     FROM daily_orders
     WHERE subscription_id = $1 AND service_date = $2::date`,
    [subscriptionId, serviceDate],
  );
  return result.rows[0] || null;
}

export async function upsertMealOverride({
  tenant_id,
  subscription_id,
  user_id,
  service_date,
  is_skipped,
  extra_note,
}) {
  const result = await pool.query(
    `INSERT INTO meal_overrides
       (tenant_id, subscription_id, user_id, service_date, is_skipped, extra_note)
     VALUES ($1, $2, $3, $4::date, $5, $6)
     ON CONFLICT (subscription_id, service_date)
     DO UPDATE SET
       is_skipped = EXCLUDED.is_skipped,
       extra_note = EXCLUDED.extra_note,
       updated_at = NOW()
     RETURNING
       id, tenant_id, subscription_id, service_date::text AS service_date,
       is_skipped, extra_note, updated_at`,
    [tenant_id, subscription_id, user_id, service_date, is_skipped, extra_note],
  );
  return result.rows[0];
}

export async function getCustomerOverrides(userId) {
  const result = await pool.query(
    `SELECT
       o.id,
       o.subscription_id,
       o.service_date::text AS service_date,
       o.is_skipped,
       o.extra_note,
       o.updated_at,
       s.meal_slot,
       t.name AS kitchen_name
     FROM meal_overrides o
     JOIN subscriptions s ON s.id = o.subscription_id
     JOIN tenants t ON t.id = o.tenant_id
     WHERE o.user_id = $1 AND o.service_date >= CURRENT_DATE
     ORDER BY o.service_date ASC, s.meal_slot ASC`,
    [userId],
  );
  return result.rows;
}

export async function deleteMealOverride(subscriptionId, serviceDate) {
  const result = await pool.query(
    `DELETE FROM meal_overrides
     WHERE subscription_id = $1 AND service_date = $2::date
     RETURNING id`,
    [subscriptionId, serviceDate],
  );
  return result.rows[0] || null;
}
