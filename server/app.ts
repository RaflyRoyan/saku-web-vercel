import { Hono } from "hono";
import { DEFAULT_ITERATIONS } from "./auth/password.js";
import { csrf } from "./auth/session.js";
import type { Claims } from "./auth/token.js";
import { systemClock, type Clock } from "./common/clock.js";
import { problem, problemFromError } from "./common/errors.js";
import { getConfig, getStore } from "./config.js";
import { akun } from "./routes/akun.js";
import { auth } from "./routes/auth.js";
import { berulang } from "./routes/berulang.js";
import { dashboard } from "./routes/dashboard.js";
import { health } from "./routes/health.js";
import { kategori } from "./routes/kategori.js";
import { kelompokKategori } from "./routes/kelompok-kategori.js";
import { pengguna } from "./routes/pengguna.js";
import { pengaturan } from "./routes/pengaturan.js";
import { periode } from "./routes/periode.js";
import { split } from "./routes/split.js";
import { trip } from "./routes/trip.js";
import { tagihanQris } from "./routes/tagihan-qris.js";
import { tabungan } from "./routes/tabungan.js";
import { targetTabungan } from "./routes/target-tabungan.js";
import { utang } from "./routes/utang.js";
import { transaksi } from "./routes/transaksi.js";
import type { Store } from "./db/store.js";

export interface Settings {
  jwtSecret: string;
  jwtExpireDays: number;
  passwordIterations: number;
  /** Pendaftaran mandiri (`POST /auth/daftar`). Hanya `DAFTAR_TERBUKA="true"` yang membukanya. */
  daftarTerbuka: boolean;
  /** Kosong = tanpa kode undangan. */
  kodeUndangan: string;
  batasDaftarPerJam: number;
}

export interface AppDeps {
  /** Lazy supaya `/api/health` tidak butuh env/database. */
  store: () => Store;
  clock: Clock;
  settings: () => Settings;
}

export type AppEnv = { Variables: AppDeps & { claims?: Claims } };

const envSettings = (): Settings => {
  const config = getConfig();
  return {
    jwtSecret: config.JWT_SECRET,
    jwtExpireDays: config.JWT_EXPIRE_DAYS,
    passwordIterations: DEFAULT_ITERATIONS,
    daftarTerbuka: config.DAFTAR_TERBUKA === "true",
    kodeUndangan: config.KODE_UNDANGAN ?? "",
    batasDaftarPerJam: config.BATAS_DAFTAR_PER_JAM,
  };
};

/** Test memakai `createApp({ store: () => storeTest, clock: new FakeClock(...), settings })` (lihat tests/helpers.ts). */
export function createApp(deps: Partial<AppDeps> = {}) {
  const resolved: AppDeps = {
    store: deps.store ?? getStore,
    clock: deps.clock ?? systemClock,
    settings: deps.settings ?? envSettings,
  };
  const app = new Hono<AppEnv>().basePath("/api");

  app.use(async (c, next) => {
    c.set("store", resolved.store);
    c.set("clock", resolved.clock);
    c.set("settings", resolved.settings);
    await next();
  });
  app.use(csrf);

  app.route("/health", health);
  app.route("/auth", auth);
  app.route("/pengguna", pengguna);
  app.route("/akun", akun);
  app.route("/kategori", kategori);
  app.route("/kelompok-kategori", kelompokKategori);
  app.route("/periode", periode);
  app.route("/transaksi", transaksi);
  app.route("/tabungan", tabungan);
  app.route("/target-tabungan", targetTabungan);
  app.route("/berulang", berulang);
  app.route("/dashboard", dashboard);
  app.route("/split", split);
  app.route("/trip", trip);
  app.route("/pengaturan", pengaturan);
  app.route("/tagihan-qris", tagihanQris);
  app.route("/utang", utang);

  app.notFound((c) => problem(c, 404, "Endpoint tidak ditemukan."));
  app.onError((err, c) => problemFromError(c, err));

  return app;
}

export const app = createApp();
