import pool from "../config/db.js";

async function resetDatabase() {
  try {
    console.log("Wiping old tables and RLS policies from Neon...");
    await pool.query("DROP SCHEMA public CASCADE;");
    await pool.query("CREATE SCHEMA public;");
    console.log("Database is now 100% clean and ready for fresh SQL tables!");
  } catch (err) {
    console.error("Reset failed:", err.message);
    process.exit(1);
  } finally {
    await pool.end();
  }
}

resetDatabase();
