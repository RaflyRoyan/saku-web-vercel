import { describe, it, expect } from "vitest";
import { siapkan, sqlTest } from "./helpers";

type Dto = {
  id: string; nama: string; nominalTarget: number; tenggat: string | null; akunId: string; akunNama: string; aktif: boolean;
  terkumpul: number; persen: number; status: string; sisaBulan: number | null; sarankanPerBulan: number;
};

async function siap() {
  const t = await siapkan();
  const uid = (await t.budi.get("/auth/me")).body.id as string;
  const buat = (o: Record<string, unknown> = {}) =>
    t.budi.post("/target-tabungan", { nama: "Liburan", nominalTarget: 12_000_000, tenggat: "2027-03-15", akunId: t.akun.BCA, ...o });
  return { ...t, uid, buat };
}

describe("Target tabungan: buat", () => {
  it("201 dengan progres kosong", async () => {
    const { buat, akun } = await siap();
    const r = await buat();
    expect(r.status).toBe(201);
    const d = r.body as Dto;
    expect(d).toMatchObject({ nama: "Liburan", nominalTarget: 12_000_000, tenggat: "2027-03-15", akunId: akun.BCA, akunNama: "BCA", aktif: true, terkumpul: 0, persen: 0, status: "berjalan" });
    expect(d.id).toMatch(/^TT/);
    expect(d.sisaBulan).toBe(5); // clock 30 Okt 2026 -> Mar 2027
    expect(d.sarankanPerBulan).toBe(2_400_000);
  });

  it("tenggat boleh kosong", async () => {
    const { buat } = await siap();
    const r = await buat({ tenggat: null });
    expect(r.status).toBe(201);
    expect(r.body).toMatchObject({ tenggat: null, sisaBulan: null, sarankanPerBulan: 0 });
  });

  it.each([
    ["nama kosong", { nama: " " }, "nama"],
    ["nominal 0", { nominalTarget: 0 }, "nominalTarget"],
    ["nominal pecahan", { nominalTarget: 1000.5 }, "nominalTarget"],
    ["nominal terlalu besar", { nominalTarget: 1_000_000_000_001 }, "nominalTarget"],
    ["tenggat salah format", { tenggat: "15-03-2027" }, "tenggat"],
    ["akun tidak ada", { akunId: "AK99999" }, "akunId"],
  ])("400: %s", async (_n, o, field) => {
    const { buat } = await siap();
    const r = await buat(o);
    expect(r.status).toBe(400);
    expect(Object.keys(r.body.errors)).toContain(field);
  });

  it("400: akun nonaktif", async () => {
    const { buat, akun } = await siap();
    await sqlTest.unsafe(`update akun set aktif = false where id = '${akun.BCA}'`);
    const r = await buat();
    expect(r.status).toBe(400);
    expect(r.body.errors.akunId[0]).toContain("nonaktif");
  });

  it("400: akun belum dipilih pengguna", async () => {
    const { buat, budi, akun } = await siap();
    await budi.put("/akun/pilihan", { ids: [akun.Mandiri] });
    const r = await buat();
    expect(r.status).toBe(400);
    expect(r.body.errors.akunId[0]).toContain("belum dipilih");
  });
});

describe("Target tabungan: baca & ubah", () => {
  it("daftar default hanya aktif, urut nama; status=semua ikut arsip", async () => {
    const { buat, budi } = await siap();
    await buat({ nama: "Motor" });
    const b = (await buat({ nama: "Darurat" })).body as Dto;
    const c = (await buat({ nama: "Arsip lama" })).body as Dto;
    expect((await budi.put(`/target-tabungan/${c.id}`, { nama: c.nama, nominalTarget: c.nominalTarget, tenggat: c.tenggat, aktif: false })).status).toBe(200);
    const aktif = (await budi.get("/target-tabungan")).body as Dto[];
    expect(aktif.map((x) => x.nama)).toEqual(["Darurat", "Motor"]);
    const semua = (await budi.get("/target-tabungan?status=semua")).body as Dto[];
    expect(semua.map((x) => x.nama)).toEqual(["Arsip lama", "Darurat", "Motor"]);
    expect((await budi.get(`/target-tabungan/${c.id}`)).status).toBe(200);
    expect(b.id).not.toBe(c.id);
  });

  it("PUT mengganti seluruh badan; akunId tidak berubah", async () => {
    const { buat, budi, akun } = await siap();
    const d = (await buat()).body as Dto;
    const r = await budi.put(`/target-tabungan/${d.id}`, { nama: "Umrah", nominalTarget: 30_000_000, tenggat: null, akunId: akun.Mandiri });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ id: d.id, nama: "Umrah", nominalTarget: 30_000_000, tenggat: null, akunId: akun.BCA, aktif: true });
  });

  it("PUT 400 untuk badan tidak valid", async () => {
    const { buat, budi } = await siap();
    const d = (await buat()).body as Dto;
    expect((await budi.put(`/target-tabungan/${d.id}`, { nama: "", nominalTarget: 1000 })).status).toBe(400);
  });

  it("id milik pengguna lain = 404", async () => {
    const { buat, admin, client } = await siap();
    const d = (await buat()).body as Dto;
    await admin.post("/pengguna", { username: "sari", password: "sari12345", nama: "Sari", peran: "user" });
    const sari = client();
    await sari.post("/auth/login", { username: "sari", password: "sari12345" });
    expect((await sari.get(`/target-tabungan/${d.id}`)).status).toBe(404);
    expect((await sari.put(`/target-tabungan/${d.id}`, { nama: "x", nominalTarget: 1000 })).status).toBe(404);
    expect((await sari.del(`/target-tabungan/${d.id}`)).status).toBe(404);
    expect(((await sari.get("/target-tabungan")).body as Dto[]).length).toBe(0);
  });

  it("akun dinonaktifkan setelah target dibuat: GET tetap 200 dengan akunNama", async () => {
    const { buat, budi, akun } = await siap();
    const d = (await buat()).body as Dto;
    await sqlTest.unsafe(`update akun set aktif = false where id = '${akun.BCA}'`);
    const r = await budi.get(`/target-tabungan/${d.id}`);
    expect(r.status).toBe(200);
    expect(r.body.akunNama).toBe("BCA");
  });
});

describe("Target tabungan: hapus", () => {
  it("target kosong → 204", async () => {
    const { buat, budi } = await siap();
    const d = (await buat()).body as Dto;
    expect((await budi.del(`/target-tabungan/${d.id}`)).status).toBe(204);
    expect((await budi.get(`/target-tabungan/${d.id}`)).status).toBe(404);
  });

  it("target yang sudah punya setoran → 409", async () => {
    const { buat, budi, uid, akun } = await siap();
    const d = (await buat()).body as Dto;
    await sqlTest.unsafe(
      `insert into tabungan (id, user_id, tanggal, jenis, periode_id, akun_id, nominal, keterangan, transaksi_id, target_id)
       values ('TB00001', '${uid}', '2026-10-30', 'simpan', 'PR00001', '${akun.BCA}', 100000, 'x', '', '${d.id}')`,
    );
    const r = await budi.del(`/target-tabungan/${d.id}`);
    expect(r.status).toBe(409);
    expect(r.body.title).toBe("Target ini sudah punya setoran/penarikan. Arsipkan saja.");
  });
});

describe("Target tabungan: dashboard", () => {
  it("tanpa target: semua 0", async () => {
    const { budi } = await siap();
    expect((await budi.get("/dashboard")).body.targetTabungan).toEqual({ aktif: 0, tercapai: 0, totalTarget: 0, totalTerkumpul: 0 });
  });

  it("hanya target aktif dihitung; tercapai = terkumpul ≥ target", async () => {
    const { budi, buat, akun } = await siap();
    await budi.post("/periode/mulai", { tanggalMulai: "2026-10-25", saldoAwal: [{ akunId: akun.BCA, saldo: 5_000_000 }] });
    const a = (await buat({ nama: "Kecil", nominalTarget: 100_000 })).body as Dto;
    const b = (await buat({ nama: "Besar", nominalTarget: 1_000_000 })).body as Dto;
    const c = (await buat({ nama: "Lama", nominalTarget: 500_000 })).body as Dto;
    await budi.post("/tabungan/setor", { akunId: akun.BCA, nominal: 100_000, targetId: a.id });
    await budi.post("/tabungan/setor", { akunId: akun.BCA, nominal: 300_000, targetId: b.id });
    await budi.post("/tabungan/setor", { akunId: akun.BCA, nominal: 50_000, targetId: c.id });
    await budi.put(`/target-tabungan/${c.id}`, { nama: "Lama", nominalTarget: 500_000, tenggat: null, aktif: false });
    expect((await budi.get("/dashboard")).body.targetTabungan).toEqual({ aktif: 2, tercapai: 1, totalTarget: 1_100_000, totalTerkumpul: 400_000 });
  });
});
