import pool from "../config/db.js";

export async function createTenant({
  name,
  slug,
  area,
  fssai_number,
  meal_timings,
}) {
  const result = await pool.query(
    `INSERT INTO tenants (name, slug, area, fssai_number, meal_timings)
     VALUES ($1, $2, $3, $4, $5::jsonb)
     RETURNING *`,
    [name, slug, area, fssai_number, JSON.stringify(meal_timings)],
  );
  return result.rows[0];
}

export async function getAllTenants(slot) {
  if (slot) {
    const result = await pool.query(
      `SELECT * FROM tenants
       WHERE is_closed = FALSE AND meal_timings ->> $1 IS NOT NULL
       ORDER BY created_at DESC`,
      [slot],
    );
    return result.rows;
  }

  const result = await pool.query(
    `SELECT * FROM tenants
     WHERE is_closed = FALSE
     ORDER BY created_at DESC`,
  );
  return result.rows;
}

export async function getTenantById(id) {
  const result = await pool.query(`SELECT * FROM tenants WHERE id = $1`, [id]);
  return result.rows[0];
}

export async function getTenantBySlug(slug) {
  const result = await pool.query(`SELECT * FROM tenants WHERE slug = $1`, [
    slug,
  ]);
  return result.rows[0];
}
