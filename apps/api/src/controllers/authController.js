import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import { z } from "zod";
import {
  createUser,
  findUserByEmail,
  findUserById,
} from "../models/userModel.js";

// Replace registerSchema with this (removed role and tenant_id):
const registerSchema = z.object({
  name: z.string().trim().min(2, "Name must be at least 2 characters"),
  phone: z.string().trim().min(10, "Enter a valid phone number"),
  email: z.string().trim().toLowerCase().email("Enter a valid email address"),
  password: z.string().min(6, "Password must be at least 6 characters"),
  dietary_pref: z.enum(["VEG", "JAIN", "NO_ONION_GARLIC"]).default("VEG"),
});

const loginSchema = z.object({
  email: z.string().trim().toLowerCase().email("Enter a valid email address"),
  password: z.string().min(1, "Password is required"),
});

// Add "export" in front of setAuthCookie so tenantController can use it:
export function setAuthCookie(res, user) {
  const token = jwt.sign(
    { id: user.id, role: user.role, tenant_id: user.tenant_id },
    process.env.JWT_ACCESS_SECRET,
    { expiresIn: "7d" },
  );

  res.cookie("accessToken", token, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    maxAge: 7 * 24 * 60 * 60 * 1000,
  });
}

// Replace handleRegister with this (hardcodes CUSTOMER and null tenant_id):
export async function handleRegister(req, res, next) {
  try {
    const parsed = registerSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({
        success: false,
        message: parsed.error.issues[0].message,
      });
    }

    const { name, phone, email, password, dietary_pref } = parsed.data;
    const password_hash = await bcrypt.hash(password, 10);

    const user = await createUser({
      tenant_id: null,
      name,
      phone,
      email,
      password_hash,
      role: "CUSTOMER",
      dietary_pref,
    });

    setAuthCookie(res, user);

    res.status(201).json({
      success: true,
      message: "Customer account created successfully",
      data: user,
    });
  } catch (error) {
    if (error.code === "23505") {
      return res.status(409).json({
        success: false,
        message: "An account with this email already exists",
      });
    }
    next(error);
  }
}

export async function handleLogin(req, res, next) {
  try {
    const parsed = loginSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({
        success: false,
        message: parsed.error.issues[0].message,
      });
    }

    const { email, password } = parsed.data;
    const user = await findUserByEmail(email);

    if (!user) {
      return res.status(401).json({
        success: false,
        message: "Invalid email or password",
      });
    }

    const isMatch = await bcrypt.compare(password, user.password_hash);
    if (!isMatch) {
      return res.status(401).json({
        success: false,
        message: "Invalid email or password",
      });
    }

    setAuthCookie(res, user);

    // Strip password_hash before sending user back
    const { password_hash, ...safeUser } = user;

    res.status(200).json({
      success: true,
      message: "Logged in successfully",
      data: safeUser,
    });
  } catch (error) {
    next(error);
  }
}

export function handleLogout(_req, res) {
  res.clearCookie("accessToken", {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
  });

  res.status(200).json({
    success: true,
    message: "Logged out successfully",
  });
}

export async function handleGetMe(req, res, next) {
  try {
    const user = await findUserById(req.user.id);
    if (!user) {
      return res.status(404).json({
        success: false,
        message: "User not found",
      });
    }

    res.status(200).json({
      success: true,
      data: user,
    });
  } catch (error) {
    next(error);
  }
}
