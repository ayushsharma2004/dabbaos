import express from "express";
import rateLimit from "express-rate-limit";
import {
  handleRegister,
  handleLogin,
  handleLogout,
  handleGetMe,
} from "../controllers/authController.js";
import { protect } from "../middlewares/authMiddleware.js";

const router = express.Router();

// Max 10 login attempts per 15 minutes per IP
const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 10,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    success: false,
    message: "Too many login attempts. Please try again after 15 minutes.",
  },
});

router.post("/register", handleRegister);
router.post("/login", loginLimiter, handleLogin);
router.post("/logout", handleLogout);
router.get("/me", protect, handleGetMe);

export default router;
