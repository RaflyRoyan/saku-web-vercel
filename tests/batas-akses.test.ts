import { describe, expect, it } from "vitest";
import { PostgresStore } from "../server/db/store";
import { sqlTest } from "./helpers";

const MENIT = 60_000;
const JAM = 60 * MENIT;
const t0 = new Date("2026-12-01T03:00:00Z");
const setelah = (ms: number) => new Date(t0.getTime() + ms);

describe("Store.hitungBatas", () => {
  it("menghitung naik per kunci, kunci lain mulai dari 1", async () => {
    const store = new PostgresStore(sqlTest);
    expect(await store.hitungBatas("daftar:a", t0, JAM)).toBe(1);
    expect(await store.hitungBatas("daftar:a", setelah(MENIT), JAM)).toBe(2);
    expect(await store.hitungBatas("daftar:a", setelah(2 * MENIT), JAM)).toBe(3);
    expect(await store.hitungBatas("daftar:b", setelah(2 * MENIT), JAM)).toBe(1);
  });

  it("reset ke 1 setelah jendela lewat, tepat di batas belum reset", async () => {
    const store = new PostgresStore(sqlTest);
    await store.hitungBatas("daftar:a", t0, JAM);
    expect(await store.hitungBatas("daftar:a", setelah(JAM), JAM)).toBe(2);
    expect(await store.hitungBatas("daftar:a", setelah(JAM + 1), JAM)).toBe(1);
    // jendela baru dimulai dari percobaan yang mereset
    expect(await store.hitungBatas("daftar:a", setelah(JAM + 2), JAM)).toBe(2);
  });

  it("menghapus baris kunci lain yang sudah lewat jendela", async () => {
    const store = new PostgresStore(sqlTest);
    await store.hitungBatas("daftar:lama", t0, JAM);
    await store.hitungBatas("daftar:baru", setelah(2 * JAM), JAM);
    const [{ n }] = await sqlTest`select count(*)::int as n from batas_akses`;
    expect(n).toBe(1);
  });

  it("atomik untuk panggilan serentak", async () => {
    const store = new PostgresStore(sqlTest);
    const hasil = await Promise.all(Array.from({ length: 5 }, () => store.hitungBatas("daftar:x", t0, JAM)));
    expect([...hasil].sort()).toEqual([1, 2, 3, 4, 5]);
  });
});
