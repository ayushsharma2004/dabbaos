import express from "express";
import cors from "cors";
import helmet from "helmet";
import cookieParser from "cookie-parser";
import dotenv from "dotenv";
import pool from "./config/db.js";
import errorHandler from "./middlewares/errorHandler.js";
import tenantRoutes from "./routes/tenantRoutes.js";
import authRoutes from "./routes/authRoutes.js";
import planRoutes from "./routes/planRoutes.js";
import menuRoutes from "./routes/menuRoutes.js";
import subscriptionRoutes from "./routes/subscriptionRoutes.js";
import overrideRoutes from "./routes/overrideRoutes.js";
import orderRoutes from "./routes/orderRoutes.js";

dotenv.config();

const app = express();
const PORT = process.env.PORT || 4000;

// Middlewares
app.use(helmet());
app.use(
  cors({
    origin: process.env.CLIENT_URL || "http://localhost:3000",
    credentials: true,
  }),
);
app.use(cookieParser());
app.use(express.json());

// Routes
app.use("/api/tenants", tenantRoutes);
app.use("/api/auth", authRoutes);
app.use("/api/plans", planRoutes);
app.use("/api/menu", menuRoutes);
app.use("/api/subscriptions", subscriptionRoutes);
app.use("/api/overrides", overrideRoutes);
app.use("/api/orders", orderRoutes);

// 1. Test Express server only
app.get("/health", (_req, res) => {
  res.status(200).json({
    success: true,
    service: "dabbaos-api",
    message: "Server is running",
  });
});

// 2. Test PostgreSQL (Neon) connection
app.get("/test-db", async (_req, res, next) => {
  try {
    const result = await pool.query(
      "SELECT current_database() AS db, NOW() AS server_time, gen_random_uuid() AS sample_uuid",
    );
    res.status(200).json({
      success: true,
      message: "PostgreSQL connected successfully",
      data: result.rows[0],
    });
  } catch (error) {
    next(error);
  }
});

// Global error handler (must be last)
app.use(errorHandler);

app.listen(PORT, () => {
  console.log(`DabbaOS API running at http://localhost:${PORT}`);
});
