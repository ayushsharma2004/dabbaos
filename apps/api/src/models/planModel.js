import pool from "../config/db.js";

export async function createPlan({
  tenant_id,
  name,
  meal_slots,
  meals_per_slot,
  validity_days,
  price_paise,
  max_capacity,
  dietary_pref,
  is_trial,
}) {
  const result = await pool.query(
    `INSERT INTO plans
       (tenant_id, name, meal_slots, meals_per_slot, validity_days, price_paise, max_capacity, dietary_pref, is_trial)
     VALUES ($1, $2, $3::text[], $4, $5, $6, $7, $8, $9)
     RETURNING *, (meals_per_slot * cardinality(meal_slots))::int AS total_meals`,
    [
      tenant_id,
      name,
      meal_slots,
      meals_per_slot,
      validity_days,
      price_paise,
      max_capacity,
      dietary_pref,
      is_trial,
    ],
  );
  return result.rows[0];
}

export async function getPlanById(planId) {
  const result = await pool.query(
    `SELECT
       p.*,
       (p.meals_per_slot * cardinality(p.meal_slots))::int AS total_meals,
       COUNT(DISTINCT s.user_id)::int AS active_subscribers,
       GREATEST(p.max_capacity - COUNT(DISTINCT s.user_id)::int, 0) AS spots_left,
       (COUNT(DISTINCT s.user_id) >= p.max_capacity) AS is_out_of_stock
     FROM plans p
     LEFT JOIN subscriptions s
       ON s.plan_id = p.id AND s.status = 'ACTIVE'
     WHERE p.id = $1
     GROUP BY p.id`,
    [planId],
  );
  return result.rows[0];
}

export async function getPlansByTenant(tenantId, slot) {
  const conditions = ["p.tenant_id = $1", "p.is_active = TRUE"];
  const values = [tenantId];

  if (slot) {
    values.push(slot);
    // Checks if the requested slot exists inside the plan's meal_slots array
    conditions.push(`$${values.length} = ANY(p.meal_slots)`);
  }

  const result = await pool.query(
    `SELECT
       p.*,
       (p.meals_per_slot * cardinality(p.meal_slots))::int AS total_meals,
       COUNT(DISTINCT s.user_id)::int AS active_subscribers,
       GREATEST(p.max_capacity - COUNT(DISTINCT s.user_id)::int, 0) AS spots_left,
       (COUNT(DISTINCT s.user_id) >= p.max_capacity) AS is_out_of_stock
     FROM plans p
     LEFT JOIN subscriptions s
       ON s.plan_id = p.id AND s.status = 'ACTIVE'
     WHERE ${conditions.join(" AND ")}
     GROUP BY p.id
     ORDER BY cardinality(p.meal_slots) DESC, p.price_paise ASC`,
    values,
  );
  return result.rows;
}

export async function deactivatePlan(planId, tenantId) {
  const result = await pool.query(
    `UPDATE plans
     SET is_active = FALSE
     WHERE id = $1 AND tenant_id = $2
     RETURNING *`,
    [planId, tenantId],
  );
  return result.rows[0];
}
