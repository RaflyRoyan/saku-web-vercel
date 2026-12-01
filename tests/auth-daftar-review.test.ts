import { describe, expect, it } from "vitest";
import { kunciIp } from "../server/common/ip";
import type { Settings } from "../server/app";
import { ADMIN, kosongkanDb, setupTest, sqlTest } from "./helpers";

async function siap(settings: Partial<Settings> = {}) {
  await kosongkanDb();
  const t = setupTest("2026-12-01T03:00:00Z", { daftarTerbuka: true, ...settings });
  expect((await t.client().post("/auth/setup", ADMIN)).status).toBe(201);
  return t;
}
const body = (i: number, extra: object = {}) => ({ username: `user${i}`, password: "rahasia123", nama: `User ${i}`, ...extra });
const IP = (ip: string) => ({ headers: { "x-forwarded-for": ip } });

describe("kunciIp", () => {
  it("IPv4 dan header kosong apa adanya", () => {
    expect(kunciIp("1.2.3.4")).toBe("1.2.3.4");
    expect(kunciIp(undefined)).toBe("tidak-dikenal");
    expect(kunciIp("  ")).toBe("tidak-dikenal");
    expect(kunciIp(" 1.2.3.4 , 9.9.9.9")).toBe("1.2.3.4");
  });
  it("IPv6 dipotong ke /64 (4 hextet pertama), termasuk bentuk '::'", () => {
    expect(kunciIp("2001:db8:1:2:aaaa:bbbb:cccc:dddd")).toBe("2001:db8:1:2");
    expect(kunciIp("2001:DB8:1:2::1")).toBe("2001:db8:1:2");
    expect(kunciIp("2001:db8::1")).toBe("2001:db8:0:0");
    expect(kunciIp("::1")).toBe("0:0:0:0");
    expect(kunciIp("::ffff:1.2.3.4")).toBe("1.2.3.4");
  });
});

describe("batas percobaan per /64 IPv6", () => {
  it("alamat berbeda di /64 yang sama berbagi hitungan, /64 lain tidak", async () => {
    const t = await siap({ batasDaftarPerJam: 2 });
    expect((await t.client().post("/auth/daftar", body(1), IP("2001:db8:1:2::1"))).status).toBe(201);
    expect((await t.client().post("/auth/daftar", body(2), IP("2001:db8:1:2:ffff::9"))).status).toBe(201);
    expect((await t.client().post("/auth/daftar", body(3), IP("2001:db8:1:2:1:2:3:4"))).status).toBe(429);
    expect((await t.client().post("/auth/daftar", body(3), IP("2001:db8:1:3::1"))).status).toBe(201);
  });
});

describe("indeks batas_akses", () => {
  it("ada indeks pada sejak", async () => {
    const rows = await sqlTest`select indexdef from pg_indexes where tablename = 'batas_akses'`;
    expect(rows.some((r) => /\(sejak\)/.test(String(r.indexdef)))).toBe(true);
  });
});

describe("kode undangan: spasi", () => {
  it("spasi/newline di env dan di input diabaikan", async () => {
    const t = await siap({ kodeUndangan: "  rahasia \n" });
    expect((await t.client().get("/auth/status")).body.perluKodeUndangan).toBe(true);
    expect((await t.client().post("/auth/daftar", body(1, { kodeUndangan: " rahasia" }))).status).toBe(201);
    expect((await t.client().post("/auth/daftar", body(2, { kodeUndangan: "rahasia\n" }))).status).toBe(201);
    expect((await t.client().post("/auth/daftar", body(3, { kodeUndangan: "salah" }))).status).toBe(400);
  });
  it("env hanya spasi = tanpa kode undangan", async () => {
    const t = await siap({ kodeUndangan: "   " });
    expect((await t.client().get("/auth/status")).body.perluKodeUndangan).toBe(false);
    expect((await t.client().post("/auth/daftar", body(1))).status).toBe(201);
  });
});
