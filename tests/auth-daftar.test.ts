import { describe, expect, it } from "vitest";
import type { Settings } from "../server/app";
import { ADMIN, kosongkanDb, setupTest, sqlTest } from "./helpers";

const BARU = { username: "sari", password: "sari12345", nama: "Sari" };
const IP = (ip: string) => ({ headers: { "x-forwarded-for": ip } });

async function siap(settings: Partial<Settings> = {}, setup = true) {
  await kosongkanDb();
  const t = setupTest("2026-12-01T03:00:00Z", settings);
  if (setup) expect((await t.client().post("/auth/setup", ADMIN)).status).toBe(201);
  return t;
}
const jumlahPengguna = async () => (await sqlTest`select count(*)::int as n from pengguna`)[0].n as number;

describe("GET /auth/status", () => {
  it("belum setup: bolehDaftar false walau terbuka", async () => {
    const t = await siap({ daftarTerbuka: true, kodeUndangan: "abc" }, false);
    expect((await t.client().get("/auth/status")).body).toEqual({ perluSetup: true, bolehDaftar: false, perluKodeUndangan: false });
  });
  it("sudah setup: sesuai pengaturan", async () => {
    const buka = await siap({ daftarTerbuka: true, kodeUndangan: "abc" });
    expect((await buka.client().get("/auth/status")).body).toEqual({ perluSetup: false, bolehDaftar: true, perluKodeUndangan: true });
    const tanpaKode = await siap({ daftarTerbuka: true });
    expect((await tanpaKode.client().get("/auth/status")).body).toEqual({ perluSetup: false, bolehDaftar: true, perluKodeUndangan: false });
    const tutup = await siap({ kodeUndangan: "abc" });
    expect((await tutup.client().get("/auth/status")).body).toEqual({ perluSetup: false, bolehDaftar: false, perluKodeUndangan: false });
  });
});

describe("POST /auth/daftar: gerbang", () => {
  it("belum setup → 409", async () => {
    const t = await siap({ daftarTerbuka: true }, false);
    const r = await t.client().post("/auth/daftar", BARU);
    expect(r.status).toBe(409);
    expect(r.body.title).toBe("Lakukan setup admin terlebih dahulu.");
  });

  it("tertutup → 403 dan tidak ada pengguna baru, juga untuk body bukan JSON", async () => {
    const t = await siap();
    const r = await t.client().post("/auth/daftar", BARU);
    expect(r.status).toBe(403);
    expect(r.body.title).toBe("Pendaftaran sedang ditutup. Minta admin membuatkan akun.");
    expect((await t.client().post("/auth/daftar", "bukan json")).status).toBe(403);
    expect((await t.client().post("/auth/daftar", "[]")).status).toBe(403);
    expect(await jumlahPengguna()).toBe(1);
  });

  it("terbuka + body bukan objek/JSON → 400", async () => {
    const t = await siap({ daftarTerbuka: true });
    expect((await t.client().post("/auth/daftar", "bukan json")).status).toBe(400);
    expect((await t.client().post("/auth/daftar", "[]")).status).toBe(400);
    expect((await t.client().post("/auth/daftar", "null")).status).toBe(400);
  });

  it("tanpa header X-Requested-With → 403 CSRF", async () => {
    const t = await siap({ daftarTerbuka: true });
    expect((await t.client().post("/auth/daftar", BARU, { csrf: false })).status).toBe(403);
    expect(await jumlahPengguna()).toBe(1);
  });
});

describe("POST /auth/daftar: sukses", () => {
  it("201, cookie, peran user walau body minta admin, bisa /auth/me", async () => {
    const t = await siap({ daftarTerbuka: true });
    const c = t.client();
    const r = await c.post("/auth/daftar", { ...BARU, peran: "admin" });
    expect(r.status).toBe(201);
    expect(r.setCookie).toContain("saku_token=");
    expect(r.body.pengguna).toMatchObject({ username: "sari", nama: "Sari", peran: "user", aktif: true });
    expect(r.body.pengguna.lastLogin).toBeTruthy();
    expect(typeof r.body.expiresAt).toBe("string");
    expect(r.body.pengguna.passwordHash).toBeUndefined();
    const me = await c.get("/auth/me");
    expect(me.status).toBe(200);
    expect(me.body.username).toBe("sari");
    const [row] = await sqlTest`select peran, created_by, id from pengguna where username = 'sari'`;
    expect(row.peran).toBe("user");
    expect(row.created_by).toBe(row.id);
  });

  it("kategori sistem dan kelompok bawaan ada dan tidak dobel", async () => {
    const t = await siap({ daftarTerbuka: true });
    const [{ k0, g0 }] = await sqlTest`select (select count(*)::int from kategori) as k0, (select count(*)::int from kelompok_kategori) as g0`;
    expect(k0).toBeGreaterThan(0);
    expect(g0).toBe(10);
    await t.client().post("/auth/daftar", BARU);
    const [{ k1, g1 }] = await sqlTest`select (select count(*)::int from kategori) as k1, (select count(*)::int from kelompok_kategori) as g1`;
    expect([k1, g1]).toEqual([k0, g0]);
  });

  it("admin tetap admin", async () => {
    const t = await siap({ daftarTerbuka: true });
    await t.client().post("/auth/daftar", BARU);
    const admin = t.client();
    expect((await admin.post("/auth/login", { username: "admin", password: ADMIN.password })).body.pengguna.peran).toBe("admin");
  });
});

describe("POST /auth/daftar: validasi", () => {
  it("username dipakai (case-insensitive) → 409 field username", async () => {
    const t = await siap({ daftarTerbuka: true });
    expect((await t.client().post("/auth/daftar", { ...BARU, username: "sari" })).status).toBe(201);
    const r = await t.client().post("/auth/daftar", { ...BARU, username: "Sari" });
    expect(r.status).toBe(409);
    expect(r.body.errors.username).toEqual(["Username sudah dipakai."]);
    expect((await t.client().post("/auth/daftar", { ...BARU, username: "ADMIN" })).status).toBe(409);
  });

  it("password lemah dan nama kosong → 400 per field", async () => {
    const t = await siap({ daftarTerbuka: true });
    const r = await t.client().post("/auth/daftar", { username: "sari", password: "123", nama: "  " });
    expect(r.status).toBe(400);
    expect(r.body.errors.password?.length).toBeGreaterThan(0);
    expect(r.body.errors.nama?.length).toBeGreaterThan(0);
    expect(r.body.errors.username).toBeUndefined();
    expect(await jumlahPengguna()).toBe(1);
  });

  it("field wajib tidak ada → 400", async () => {
    const t = await siap({ daftarTerbuka: true });
    const r = await t.client().post("/auth/daftar", {});
    expect(r.status).toBe(400);
    expect(Object.keys(r.body.errors).sort()).toEqual(["nama", "password", "username"]);
  });
});

describe("POST /auth/daftar: kode undangan", () => {
  it("wajib bila di-set: kosong, salah, bertipe angka, panjang beda → 400 field kodeUndangan", async () => {
    const t = await siap({ daftarTerbuka: true, kodeUndangan: "rahasia-keluarga" });
    for (const kodeUndangan of [undefined, "", "salah", "rahasia-keluarga-x", 12345, null, { a: 1 }]) {
      const r = await t.client().post("/auth/daftar", { ...BARU, kodeUndangan });
      expect(r.status, JSON.stringify(kodeUndangan)).toBe(400);
      expect(r.body.errors.kodeUndangan).toEqual(["Kode undangan salah."]);
    }
    expect(await jumlahPengguna()).toBe(1);
    expect((await t.client().post("/auth/daftar", { ...BARU, kodeUndangan: "rahasia-keluarga" })).status).toBe(201);
  });

  it("tanpa env, field kodeUndangan diabaikan", async () => {
    const t = await siap({ daftarTerbuka: true });
    expect((await t.client().post("/auth/daftar", { ...BARU, kodeUndangan: 123 })).status).toBe(201);
  });
});

describe("POST /auth/daftar: batas percobaan", () => {
  const body = (i: number) => ({ username: `user${i}`, password: "rahasia123", nama: `User ${i}` });

  it("percobaan ke-(batas+1) per IP → 429, IP lain tetap bisa, header berdaftar memakai bagian pertama", async () => {
    const t = await siap({ daftarTerbuka: true, batasDaftarPerJam: 3 });
    // campuran sukses, gagal validasi, dan username dipakai: semuanya dihitung
    expect((await t.client().post("/auth/daftar", body(1), IP("1.1.1.1"))).status).toBe(201);
    expect((await t.client().post("/auth/daftar", { username: "x" }, IP("1.1.1.1"))).status).toBe(400);
    expect((await t.client().post("/auth/daftar", body(1), IP("1.1.1.1, 9.9.9.9"))).status).toBe(409);
    const r = await t.client().post("/auth/daftar", body(2), IP(" 1.1.1.1 "));
    expect(r.status).toBe(429);
    expect(r.body.title).toBe("Terlalu banyak pendaftaran. Coba lagi nanti.");
    expect((await t.client().post("/auth/daftar", body(2), IP("2.2.2.2"))).status).toBe(201);
    expect(await jumlahPengguna()).toBe(3);
  });

  it("lewat 1 jam bisa lagi", async () => {
    const t = await siap({ daftarTerbuka: true, batasDaftarPerJam: 1 });
    expect((await t.client().post("/auth/daftar", body(1), IP("1.1.1.1"))).status).toBe(201);
    expect((await t.client().post("/auth/daftar", body(2), IP("1.1.1.1"))).status).toBe(429);
    t.clock.advance(61 * 60_000);
    expect((await t.client().post("/auth/daftar", body(2), IP("1.1.1.1"))).status).toBe(201);
  });

  it("tertutup dan belum setup tidak menaikkan hitungan", async () => {
    const tutup = await siap({ batasDaftarPerJam: 1 });
    for (let i = 0; i < 3; i++) expect((await tutup.client().post("/auth/daftar", body(i), IP("1.1.1.1"))).status).toBe(403);
    const [{ n }] = await sqlTest`select count(*)::int as n from batas_akses`;
    expect(n).toBe(0);
    const belum = await siap({ daftarTerbuka: true, batasDaftarPerJam: 1 }, false);
    for (let i = 0; i < 3; i++) expect((await belum.client().post("/auth/daftar", body(i), IP("1.1.1.1"))).status).toBe(409);
    const [{ n: n2 }] = await sqlTest`select count(*)::int as n from batas_akses`;
    expect(n2).toBe(0);
  });

  it("tanpa header IP memakai kunci daftar:tidak-dikenal", async () => {
    const t = await siap({ daftarTerbuka: true });
    await t.client().post("/auth/daftar", body(1));
    const rows = await sqlTest`select kunci, jumlah from batas_akses`;
    expect(rows.map((r) => [r.kunci, r.jumlah])).toEqual([["daftar:tidak-dikenal", 1]]);
  });

  it("hitungan bertahan walau pendaftaran gagal", async () => {
    const t = await siap({ daftarTerbuka: true, batasDaftarPerJam: 2 });
    expect((await t.client().post("/auth/daftar", { ...body(1), username: "admin" }, IP("1.1.1.1"))).status).toBe(409);
    expect((await t.client().post("/auth/daftar", { ...body(1), username: "admin" }, IP("1.1.1.1"))).status).toBe(409);
    expect((await t.client().post("/auth/daftar", body(1), IP("1.1.1.1"))).status).toBe(429);
  });
});

describe("POST /auth/daftar: serentak", () => {
  it("dua pendaftaran username sama: satu 201, satu 409", async () => {
    const t = await siap({ daftarTerbuka: true });
    const hasil = await Promise.all([
      t.client().post("/auth/daftar", BARU, IP("1.1.1.1")),
      t.client().post("/auth/daftar", BARU, IP("2.2.2.2")),
    ]);
    expect(hasil.map((r) => r.status).sort()).toEqual([201, 409]);
    expect(hasil.find((r) => r.status === 409)?.body.errors.username).toEqual(["Username sudah dipakai."]);
    expect(await jumlahPengguna()).toBe(2);
  });
});
