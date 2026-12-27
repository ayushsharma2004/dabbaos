import pool from "../config/db.js";

export async function upsertMenuItem({
  tenant_id,
  plan_id,
  day_of_week,
  meal_slot,
  title,
  description,
  is_jain_friendly,
}) {
  const result = await pool.query(
    `INSERT INTO menu_items (tenant_id, plan_id, day_of_week, meal_slot, title, description, is_jain_friendly)
     VALUES ($1, $2, $3, $4, $5, $6, $7)
     ON CONFLICT (plan_id, day_of_week, meal_slot)
     DO UPDATE SET
       title = EXCLUDED.title,
       description = EXCLUDED.description,
       is_jain_friendly = EXCLUDED.is_jain_friendly
     RETURNING *`,
    [
      tenant_id,
      plan_id,
      day_of_week,
      meal_slot,
      title,
      description,
      is_jain_friendly,
    ],
  );
  return result.rows[0];
}

export async function getMenuByPlan(planId, slot) {
  if (slot) {
    const result = await pool.query(
      `SELECT * FROM menu_items
       WHERE plan_id = $1 AND meal_slot = $2
       ORDER BY day_of_week ASC`,
      [planId, slot],
    );
    return result.rows;
  }

  const result = await pool.query(
    `SELECT * FROM menu_items
     WHERE plan_id = $1
     ORDER BY day_of_week ASC, meal_slot ASC`,
    [planId],
  );
  return result.rows;
}

export async function deleteMenuItem(menuId, tenantId) {
  const result = await pool.query(
    `DELETE FROM menu_items
     WHERE id = $1 AND tenant_id = $2
     RETURNING *`,
    [menuId, tenantId],
  );
  return result.rows[0];
}
