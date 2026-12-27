import pool from "../config/db.js";

export async function createUser({
  tenant_id,
  name,
  phone,
  email,
  password_hash,
  role,
  dietary_pref,
}) {
  const result = await pool.query(
    `INSERT INTO users (tenant_id, name, phone, email, password_hash, role, dietary_pref)
     VALUES ($1, $2, $3, $4, $5, $6, $7)
     RETURNING id, tenant_id, name, phone, email, role, dietary_pref, wallet_balance_paise, created_at`,
    [tenant_id, name, phone, email, password_hash, role, dietary_pref],
  );
  return result.rows[0];
}

export async function findUserByEmail(email) {
  const result = await pool.query(`SELECT * FROM users WHERE email = $1`, [
    email,
  ]);
  return result.rows[0];
}

export async function findUserById(id) {
  const result = await pool.query(
    `SELECT id, tenant_id, name, phone, email, role, dietary_pref, wallet_balance_paise, created_at
     FROM users
     WHERE id = $1`,
    [id],
  );
  return result.rows[0];
}
