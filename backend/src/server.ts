import express, { Application, Request, Response } from "express";
import { createServer } from "http";
import cors from "cors";
import compression from "compression";
import dotenv from "dotenv";
import connectDB from "./config/db";
import routes from "./routes";
import { errorHandler } from "./middleware/errorHandler";
import { notFound } from "./middleware/notFound";
import { apiRateLimiter } from "./middleware/rateLimiter";
import { ensureDefaultAdmin } from "./utils/ensureDefaultAdmin";
import { seedHeaderCategories } from "./utils/seedHeaderCategories";
import { initializeSocket } from "./socket/socketService";
import { initializeFirebaseAdmin } from "./services/firebaseAdmin";
import { applyRazorpayMode } from "./config/razorpayEnv";

// Load environment variables - reloaded for Phase 2
// Reload timestamp: 2026-09-26T12:58:30
dotenv.config();
applyRazorpayMode();

if (process.env.NODE_ENV === "production" && !process.env.JWT_SECRET) {
  throw new Error("JWT_SECRET environment variable is required in production");
}

// Server Instance
const app: Application = express();
app.set("trust proxy", 1);
const httpServer = createServer(app);

// Helper to clean origin string (remove quotes, trailing slashes, whitespace)
const cleanOrigin = (url: string): string =>
  url.trim().replace(/^['"]|['"]$/g, "").replace(/\/$/, "");

// Environment-driven CORS configuration
const parseOrigins = (raw?: string): string[] => {
  if (!raw) return [];
  return raw
    .split(",")
    .map(cleanOrigin)
    .filter(url => url.length > 0);
};

const allowedOrigins = [
  ...parseOrigins(process.env.FRONTEND_URL),
  ...parseOrigins(process.env.CORS_ORIGINS),
  "http://localhost:5173",
  "http://localhost:5174",
  "http://localhost:5175",
  "http://localhost:3000",
  "http://127.0.0.1:5173",
  "http://127.0.0.1:5174",
  "http://127.0.0.1:5175",
  "http://127.0.0.1:3000"
];

const isLocalhostOrigin = (origin: string): boolean => {
  return (
    /^https?:\/\/(localhost|127\.0\.0\.1)(:[0-9]+)?$/.test(origin) ||
    origin === "capacitor://localhost" ||
    origin === "ionic://localhost"
  );
};

const corsOptions = {
  origin: (origin: string | undefined, callback: (err: Error | null, allow?: boolean) => void) => {
    // Allow requests with no origin (mobile apps, Postman, server-to-server)
    if (!origin) {
      return callback(null, true);
    }

    // Always allow any localhost / loopback port (dev or local deployment)
    if (isLocalhostOrigin(origin) || process.env.NODE_ENV !== "production") {
      if (isLocalhostOrigin(origin)) {
        return callback(null, true);
      }
    }

    // Normalize origin (remove trailing slash and surrounding quotes)
    const normalizedOrigin = cleanOrigin(origin);

    // Check if origin is in allowed list (exact match or normalized)
    const isAllowed = allowedOrigins.some(allowed => {
      const normalizedAllowed = cleanOrigin(allowed);
      if (normalizedOrigin === normalizedAllowed || origin === normalizedAllowed) return true;
      if (normalizedAllowed.includes("www.")) {
        const nonWww = normalizedAllowed.replace("www.", "");
        if (normalizedOrigin === nonWww || origin === nonWww) return true;
      } else {
        const withWww = normalizedAllowed.replace(/^(https?:\/\/)/, "$1www.");
        if (normalizedOrigin === withWww || origin === withWww) return true;
      }
      return false;
    });

    if (isAllowed) {
      return callback(null, true);
    }

    // Reject if not allowed - return false instead of error for better handling
    return callback(null, false);
  },
  credentials: true,
  methods: ["GET", "POST", "PUT", "DELETE", "PATCH", "OPTIONS"],
  allowedHeaders: [
    "Content-Type",
    "Authorization",
    "X-Requested-With",
    "Accept",
    "Origin",
    "x-channel",
    "x-seller-channel",
    "X-Channel",
    "X-Seller-Channel",
  ],
  // X-Refreshed-Token: renewed login token (sliding session, see middleware/auth.ts)
  exposedHeaders: ["Content-Length", "Content-Type", "X-Refreshed-Token"],
  maxAge: 86400,
};

// Apply compression middleware - Reduces payload size effectively
app.use(compression());

// Basic security headers (defense-in-depth)
app.use((_req, res, next) => {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
  res.setHeader("X-XSS-Protection", "0");
  next();
});

// Apply general API rate limiter (excludes /health and /webhook routes)
app.use("/api", apiRateLimiter);

// Apply CORS middleware - This handles everything including preflight
app.use(cors(corsOptions));

import path from "path";

app.use(express.json({
  // Keep the exact request bytes for webhook HMAC verification (Razorpay signs the raw
  // body; re-serialising parsed JSON can differ byte-for-byte and reject valid webhooks).
  verify: (req: any, _res, buf) => {
    if (req.originalUrl && req.originalUrl.includes("/webhook")) {
      req.rawBody = buf.toString("utf8");
    }
  },
}));
app.use(express.urlencoded({ extended: true }));

// Serve local uploaded files statically
app.use("/uploads", express.static(path.join(process.cwd(), "uploads")));

// Initialize Socket.io
const io = initializeSocket(httpServer);
app.set("io", io);

// Routes
app.get("/", (_req: Request, res: Response) => {
  res.json({
    message: "Olovely API Server is running!",
    version: "1.0.0",
    socketIO: "Listening for WebSocket connections",
  });
});

// Request logger for home page debugging (Development mode only)
if (process.env.NODE_ENV !== "production") {
  app.use((req, _res, next) => {
    if (req.path.includes('/customer/home')) {
      console.log(`[REQUEST] ${req.method} ${req.originalUrl} - query:`, req.query);
    }
    next();
  });
}

// API Routes
app.use("/api/v1", routes);

// Error handling middleware (must be last)
app.use(notFound);
app.use(errorHandler);

const PORT = process.env.PORT || 5000;

async function startServer() {
  // Connect DB then ensure default admin exists
  await connectDB();
  await ensureDefaultAdmin();
  await seedHeaderCategories();

  // Initialize Firebase Admin SDK for push notifications
  initializeFirebaseAdmin();

  // R-03: scheduled escrow release (return-window expiry → withdrawable), lease-locked per job
  const { startFinanceScheduler } = await import("./services/financeScheduler");
  startFinanceScheduler();

  // Handle server errors gracefully (e.g., port already in use)
  httpServer.on('error', (error: NodeJS.ErrnoException) => {
    if (error.code === 'EADDRINUSE') {
      console.error(`\n\x1b[31m✗ Port ${PORT} is already in use!\x1b[0m`);
      console.error(`\x1b[33m  → Another instance of the server may be running.\x1b[0m`);
      console.error(`\x1b[33m  → Run: taskkill /f /im node.exe (Windows) or killall node (Mac/Linux)\x1b[0m`);
      console.error(`\x1b[33m  → Or change PORT in .env file\x1b[0m\n`);
      process.exit(1);
    } else {
      console.error('\n\x1b[31m✗ Server error:\x1b[0m', error);
      process.exit(1);
    }
  });

  httpServer.listen(PORT, () => {
    console.log("\n\x1b[32m✓\x1b[0m \x1b[1mOlovely Server Started\x1b[0m");
    console.log(`   \x1b[36mPort:\x1b[0m http://localhost:${PORT}`);
    console.log(
      `   \x1b[36mEnvironment:\x1b[0m ${process.env.NODE_ENV || "development"}`
    );
    console.log(`   [DEBUG] Server reloaded at: ${new Date().toISOString()} (Inventory Unification Update)`);
  });
}

startServer().catch((err) => {
  console.error("\n\x1b[31m✗ Failed to start server\x1b[0m");
  console.error(err);
  process.exit(1);
});
// Reload trigger hybrid-all-categories-reload 2026-09-26-11:49
