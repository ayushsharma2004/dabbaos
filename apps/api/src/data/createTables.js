import pool from "../config/db.js";

async function createTables() {
  try {
    // 1. Kitchens (Tenants)
    await pool.query(`
      CREATE TABLE IF NOT EXISTS tenants (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        slug TEXT NOT NULL UNIQUE,
        name TEXT NOT NULL,
        area TEXT NOT NULL,
        fssai_number TEXT NOT NULL UNIQUE,
        meal_timings JSONB NOT NULL DEFAULT '{}'::jsonb,
        kyc_status TEXT NOT NULL DEFAULT 'PENDING',
        is_closed BOOLEAN NOT NULL DEFAULT FALSE,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);

    await pool.query(`
      ALTER TABLE tenants
      ADD COLUMN IF NOT EXISTS is_closed BOOLEAN NOT NULL DEFAULT FALSE;
    `);

    // 2. Users (now includes inflation-proof Rupee Wallet balance in paise)
    await pool.query(`
      CREATE TABLE IF NOT EXISTS users (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        tenant_id UUID REFERENCES tenants(id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        phone TEXT NOT NULL,
        email TEXT NOT NULL UNIQUE,
        password_hash TEXT NOT NULL,
        role TEXT NOT NULL DEFAULT 'CUSTOMER',
        dietary_pref TEXT NOT NULL DEFAULT 'VEG',
        wallet_balance_paise INT NOT NULL DEFAULT 0 CHECK (wallet_balance_paise >= 0),
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);

    await pool.query(`
      ALTER TABLE users
      ADD COLUMN IF NOT EXISTS wallet_balance_paise INT NOT NULL DEFAULT 0 CHECK (wallet_balance_paise >= 0);
    `);

    // 3. Subscription Plans (added validity_days to prevent 2-year zombie plans)
    await pool.query(`
      CREATE TABLE IF NOT EXISTS plans (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        meal_slots TEXT[] NOT NULL CHECK (
          cardinality(meal_slots) BETWEEN 1 AND 4
          AND meal_slots <@ ARRAY['MORNING', 'AFTERNOON', 'EVENING', 'NIGHT']::text[]
        ),
        meals_per_slot INT NOT NULL CHECK (meals_per_slot > 0),
        validity_days INT NOT NULL DEFAULT 45 CHECK (validity_days BETWEEN 1 AND 180),
        price_paise INT NOT NULL CHECK (price_paise >= 0),
        max_capacity INT NOT NULL CHECK (max_capacity > 0),
        dietary_pref TEXT NOT NULL DEFAULT 'VEG' CHECK (dietary_pref IN ('VEG', 'JAIN', 'NO_ONION_GARLIC')),
        is_trial BOOLEAN NOT NULL DEFAULT FALSE,
        is_active BOOLEAN NOT NULL DEFAULT TRUE,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        UNIQUE (tenant_id, name)
      );
    `);

    // 4. Weekly Menu Items (linked to Plan + Day + Slot)
    await pool.query(`
      CREATE TABLE IF NOT EXISTS menu_items (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
        plan_id UUID NOT NULL REFERENCES plans(id) ON DELETE CASCADE,
        day_of_week INT NOT NULL CHECK (day_of_week BETWEEN 1 AND 7),
        meal_slot TEXT NOT NULL CHECK (meal_slot IN ('MORNING', 'AFTERNOON', 'EVENING', 'NIGHT')),
        title TEXT NOT NULL,
        description TEXT,
        is_jain_friendly BOOLEAN NOT NULL DEFAULT FALSE,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        UNIQUE (plan_id, day_of_week, meal_slot)
      );
    `);

    // 5. Customer Subscriptions (snapshots unit_price_paise & expires_at at checkout)
    await pool.query(`
      CREATE TABLE IF NOT EXISTS subscriptions (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        group_id UUID NOT NULL DEFAULT gen_random_uuid(),
        tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
        user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        plan_id UUID NOT NULL REFERENCES plans(id) ON DELETE RESTRICT,
        meal_slot TEXT NOT NULL CHECK (meal_slot IN ('MORNING', 'AFTERNOON', 'EVENING', 'NIGHT')),
        total_meals INT NOT NULL CHECK (total_meals > 0),
        remaining_meals INT NOT NULL CHECK (remaining_meals >= 0),
        unit_price_paise INT NOT NULL CHECK (unit_price_paise >= 0),
        status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'PAUSED', 'EXPIRED', 'CANCELLED')),
        dietary_pref TEXT NOT NULL DEFAULT 'VEG' CHECK (dietary_pref IN ('VEG', 'JAIN', 'NO_ONION_GARLIC')),
        delivery_address TEXT NOT NULL,
        start_date DATE NOT NULL DEFAULT CURRENT_DATE,
        expires_at DATE NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);

    // Rule: Max 1 ACTIVE subscription per meal_slot per customer (max 4 active slots total)
    await pool.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS unique_active_sub_per_slot
      ON subscriptions (user_id, meal_slot)
      WHERE status = 'ACTIVE';
    `);

    // 6. Wallet Transactions (audit receipts for every rupee credited/spent)
    await pool.query(`
      CREATE TABLE IF NOT EXISTS wallet_transactions (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        subscription_id UUID REFERENCES subscriptions(id) ON DELETE SET NULL,
        amount_paise INT NOT NULL CHECK (amount_paise <> 0),
        reason TEXT NOT NULL CHECK (reason IN (
          'EXPIRY_CONVERSION',
          'KITCHEN_CLOSURE_REFUND',
          'SUBSCRIPTION_PAYMENT'
        )),
        note TEXT,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);

    // 7. Pre-Cutoff Meal Overrides (customer skips or adds a delivery note for a specific date)
    await pool.query(`
      CREATE TABLE IF NOT EXISTS meal_overrides (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
        subscription_id UUID NOT NULL REFERENCES subscriptions(id) ON DELETE CASCADE,
        user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        service_date DATE NOT NULL,
        is_skipped BOOLEAN NOT NULL DEFAULT TRUE,
        extra_note TEXT,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        UNIQUE (subscription_id, service_date)
      );
    `);

    // 8. Daily Orders (locked for cooking, delivery, and Earned-Per-Delivery payouts)
    await pool.query(`
      CREATE TABLE IF NOT EXISTS daily_orders (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
        subscription_id UUID NOT NULL REFERENCES subscriptions(id) ON DELETE CASCADE,
        customer_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        plan_id UUID NOT NULL REFERENCES plans(id) ON DELETE RESTRICT,
        runner_id UUID REFERENCES users(id) ON DELETE SET NULL,
        service_date DATE NOT NULL,
        meal_slot TEXT NOT NULL CHECK (meal_slot IN ('MORNING', 'AFTERNOON', 'EVENING', 'NIGHT')),
        status TEXT NOT NULL DEFAULT 'LOCKED' CHECK (status IN (
          'LOCKED',
          'SKIPPED',
          'DELIVERED',
          'RAIN_CANCELLED',
          'DISPUTED'
        )),
        dietary_pref TEXT NOT NULL CHECK (dietary_pref IN ('VEG', 'JAIN', 'NO_ONION_GARLIC')),
        delivery_address TEXT NOT NULL,
        extra_note TEXT,
        unit_price_paise INT NOT NULL CHECK (unit_price_paise >= 0),
        payout_status TEXT NOT NULL DEFAULT 'UNPAID' CHECK (payout_status IN ('UNPAID', 'PAID', 'REFUNDED')),
        delivered_at TIMESTAMPTZ,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        UNIQUE (subscription_id, service_date)
      );
    `);

    // 9. Planned Kitchen Holidays (declared in advance before orders lock)
    await pool.query(`
      CREATE TABLE IF NOT EXISTS kitchen_holidays (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
        holiday_date DATE NOT NULL,
        meal_slot TEXT NOT NULL DEFAULT 'ALL' CHECK (
          meal_slot IN ('ALL', 'MORNING', 'AFTERNOON', 'EVENING', 'NIGHT')
        ),
        reason TEXT NOT NULL DEFAULT 'Kitchen closed',
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        UNIQUE (tenant_id, holiday_date, meal_slot)
      );
    `);

    console.log("Tables ready: Kitchen Holidays");
  } catch (error) {
    console.error("Error creating tables:", error.message);
    process.exit(1);
  } finally {
    await pool.end();
  }
}

createTables();
