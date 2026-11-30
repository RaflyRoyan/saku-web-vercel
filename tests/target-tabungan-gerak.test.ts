import { describe, it, expect } from "vitest";
import { siapkan } from "./helpers";

type Dto = { id: string; terkumpul: number; aktif: boolean; status: string };
type Riwayat = { id: string; jenis: string; akunId: string; nominal: number; targetId: string | null; targetNama: string };
type Tab = { perAkun: { akunId: string; saldo: number; belumDialokasikan: number }[]; riwayat: Riwayat[] };

/** Periode aktif sejak 25 Okt 2026: BCA 5.000.000 dan Mandiri 1.000.000, satu target "Liburan" di BCA. */
async function siap() {
  const t = await siapkan();
  const { budi, akun } = t;
  const p1 = (await budi.post("/periode/mulai", { tanggalMulai: "2026-10-25", saldoAwal: [{ akunId: akun.BCA, saldo: 5_000_000 }, { akunId: akun.Mandiri, saldo: 1_000_000 }] })).body.periode;
  const target = async (o: Record<string, unknown> = {}) =>
    (await budi.post("/target-tabungan", { nama: "Liburan", nominalTarget: 12_000_000, tenggat: "2027-03-15", akunId: akun.BCA, ...o })).body as Dto;
  const setor = (nominal: number, targetId?: string, akunId = akun.BCA) => budi.post("/tabungan/setor", { akunId, nominal, ...(targetId ? { targetId } : {}) });
  const tarik = (nominal: number, targetId?: string, akunId = akun.BCA) => budi.post("/tabungan/tarik", { akunId, nominal, ...(targetId ? { targetId } : {}) });
  const tgt = async (id: string) => (await budi.get(`/target-tabungan/${id}`)).body as Dto;
  const tab = async () => (await budi.get("/tabungan")).body as Tab;
  const belum = async (akunId = akun.BCA) => (await tab()).perAkun.find((a) => a.akunId === akunId)?.belumDialokasikan ?? 0;
  const arsipkan = (id: string) => budi.put(`/target-tabungan/${id}`, { nama: "Arsip", nominalTarget: 12_000_000, tenggat: null, aktif: false });
  return { ...t, p1, target, setor, tarik, tgt, tab, belum, arsipkan };
}

describe("setor dengan targetId", () => {
  it("masuk ke terkumpul target, belumDialokasikan tidak naik", async () => {
    const { target, setor, tgt, belum } = await siap();
    const d = await target();
    const r = await setor(200_000, d.id);
    expect(r.status).toBe(201);
    expect((await tgt(d.id)).terkumpul).toBe(200_000);
    expect(await belum()).toBe(0);
  });

  it("tanpa targetId: perilaku lama, belumDialokasikan naik", async () => {
    const { target, setor, belum, tab } = await siap();
    await target();
    expect((await setor(100_000)).status).toBe(201);
    expect(await belum()).toBe(100_000);
    expect((await tab()).perAkun[0]!.saldo).toBe(100_000);
  });

  it("400 untuk target tidak ada, milik pengguna lain, atau akun beda", async () => {
    const { target, setor, admin, client, akun } = await siap();
    const d = await target();
    const dMandiri = await target({ nama: "Laptop", akunId: akun.Mandiri });
    const ada = await setor(10_000, "TT99999");
    expect(ada.status).toBe(400);
    expect(Object.keys(ada.body.errors)).toContain("targetId");
    const beda = await setor(10_000, dMandiri.id);
    expect(beda.status).toBe(400);
    expect(Object.keys(beda.body.errors)).toContain("targetId");

    await admin.post("/pengguna", { username: "sari", password: "sari12345", nama: "Sari", peran: "user" });
    const sari = client();
    await sari.post("/auth/login", { username: "sari", password: "sari12345" });
    await sari.post("/periode/mulai", { tanggalMulai: "2026-10-25", saldoAwal: [{ akunId: akun.BCA, saldo: 1_000_000 }] });
    const lain = await sari.post("/tabungan/setor", { akunId: akun.BCA, nominal: 1000, targetId: d.id });
    expect(lain.status).toBe(400);
    expect(Object.keys(lain.body.errors)).toContain("targetId");
  });

  it("422 untuk target arsip", async () => {
    const { target, setor, arsipkan } = await siap();
    const d = await target();
    await arsipkan(d.id);
    expect((await setor(10_000, d.id)).status).toBe(422);
  });
});

describe("tarik dengan/tanpa targetId", () => {
  it("dengan targetId: melebihi terkumpul 422, sama dengan terkumpul 201", async () => {
    const { target, setor, tarik, tgt } = await siap();
    const d = await target();
    await setor(300_000, d.id);
    await setor(500_000); // tanpa target, supaya saldo tabungan akun cukup
    expect((await tarik(300_001, d.id)).status).toBe(422);
    expect((await tarik(300_000, d.id)).status).toBe(201);
    expect((await tgt(d.id)).terkumpul).toBe(0);
  });

  it("tanpa targetId pada akun yang punya target aktif: dibatasi belumDialokasikan", async () => {
    const { target, setor, tarik, belum } = await siap();
    const d = await target();
    await setor(300_000);
    await setor(200_000, d.id);
    expect(await belum()).toBe(300_000);
    expect((await tarik(400_000)).status).toBe(422);
    expect((await tarik(300_000)).status).toBe(201);
    expect(await belum()).toBe(0);
  });

  it("akun tanpa target: perilaku lama, hanya dibatasi saldo tabungan", async () => {
    const { target, setor, tarik, akun } = await siap();
    await target(); // target di BCA, bukan Mandiri
    await setor(200_000, undefined, akun.Mandiri);
    expect((await tarik(100_000, undefined, akun.Mandiri)).status).toBe(201);
    expect((await tarik(100_001, undefined, akun.Mandiri)).status).toBe(422);
  });

  it("akun yang hanya punya target arsip bersaldo: tarik tanpa targetId dibatasi belumDialokasikan", async () => {
    const { target, setor, tarik, arsipkan, belum } = await siap();
    const d = await target();
    await setor(500_000, d.id);
    await arsipkan(d.id);
    await setor(100_000);
    expect(await belum()).toBe(100_000);
    expect((await tarik(300_000)).status).toBe(422);
    expect((await tarik(100_000)).status).toBe(201);
  });
});

describe("PUT /tabungan/{id}/target", () => {
  it("pindah baris, lepas dengan null, dan riwayat memuat targetId/targetNama", async () => {
    const { budi, target, setor, tgt, tab } = await siap();
    const d = await target();
    await setor(250_000);
    const baris = (await tab()).riwayat.find((r) => r.jenis === "simpan")!;
    expect(baris).toMatchObject({ targetId: null, targetNama: "" });

    const r = await budi.put(`/tabungan/${baris.id}/target`, { targetId: d.id });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ id: baris.id, targetId: d.id, targetNama: "Liburan" });
    expect((await tgt(d.id)).terkumpul).toBe(250_000);
    expect((await tab()).riwayat.find((x) => x.id === baris.id)).toMatchObject({ targetId: d.id, targetNama: "Liburan" });

    expect((await budi.put(`/tabungan/${baris.id}/target`, { targetId: null })).status).toBe(200);
    expect((await tgt(d.id)).terkumpul).toBe(0);
  });

  it("400 untuk target akun lain; 404 untuk baris milik pengguna lain", async () => {
    const { budi, target, setor, tab, akun, admin, client } = await siap();
    await target();
    const dMandiri = await target({ nama: "Laptop", akunId: akun.Mandiri });
    await setor(100_000);
    const baris = (await tab()).riwayat.find((r) => r.jenis === "simpan")!;
    const beda = await budi.put(`/tabungan/${baris.id}/target`, { targetId: dMandiri.id });
    expect(beda.status).toBe(400);
    expect(Object.keys(beda.body.errors)).toContain("targetId");

    await admin.post("/pengguna", { username: "sari", password: "sari12345", nama: "Sari", peran: "user" });
    const sari = client();
    await sari.post("/auth/login", { username: "sari", password: "sari12345" });
    expect((await sari.put(`/tabungan/${baris.id}/target`, { targetId: null })).status).toBe(404);
  });

  it("422 bila pindah membuat terkumpul target asal negatif", async () => {
    const { budi, target, setor, tarik, tab, tgt } = await siap();
    const d = await target();
    await setor(500_000, d.id);
    await tarik(300_000, d.id);
    const simpan = (await tab()).riwayat.find((r) => r.jenis === "simpan")!;
    expect((await budi.put(`/tabungan/${simpan.id}/target`, { targetId: null })).status).toBe(422);
    expect((await tgt(d.id)).terkumpul).toBe(200_000);
  });

  it("422 bila pindah membuat belumDialokasikan negatif pada akun bertarget", async () => {
    const { budi, target, setor, tarik, tab } = await siap();
    const d = await target();
    await setor(500_000);
    await tarik(300_000); // tanpa target: belum = 200.000
    await setor(100_000, d.id);
    // memindahkan setor 500.000 tanpa target ke target membuat belum = −300.000
    const simpan = (await tab()).riwayat.find((r) => r.jenis === "simpan" && r.nominal === 500_000)!;
    expect((await budi.put(`/tabungan/${simpan.id}/target`, { targetId: d.id })).status).toBe(422);
  });

  it("422 untuk target arsip sebagai tujuan", async () => {
    const { budi, target, setor, tab, arsipkan } = await siap();
    const d = await target();
    await setor(100_000);
    await arsipkan(d.id);
    const baris = (await tab()).riwayat.find((r) => r.jenis === "simpan")!;
    expect((await budi.put(`/tabungan/${baris.id}/target`, { targetId: d.id })).status).toBe(422);
  });
});

describe("integrasi dengan tutup periode & hapus", () => {
  it("hitung ulang setor periode tertutup menjaga target_id", async () => {
    const { budi, akun, makan, clock, target, tgt, tab } = await siap();
    const d = await target();
    const keluar = (await budi.post("/transaksi", { tipe: "keluar", akunId: akun.BCA, kategoriId: makan, nominal: 100_000, tanggal: "2026-10-26" })).body;
    clock.set("2026-11-25T03:00:00Z");
    expect((await budi.post("/periode/mulai", { saldoAwal: [{ akunId: akun.BCA, saldo: 5_000_000 }] })).status).toBe(201);

    const setorBca = (await tab()).riwayat.find((r) => r.jenis === "setor" && r.akunId === akun.BCA)!;
    expect(setorBca.nominal).toBe(4_900_000);
    expect((await budi.put(`/tabungan/${setorBca.id}/target`, { targetId: d.id })).status).toBe(200);
    expect((await tgt(d.id)).terkumpul).toBe(4_900_000);

    const edit = await budi.put(`/transaksi/${keluar.id}`, { tipe: "keluar", akunId: akun.BCA, kategoriId: makan, nominal: 300_000, tanggal: "2026-10-26" });
    expect(edit.status).toBe(200);
    const sesudah = (await tab()).riwayat.find((r) => r.id === setorBca.id)!;
    expect(sesudah).toMatchObject({ nominal: 4_700_000, targetId: d.id });
    expect((await tgt(d.id)).terkumpul).toBe(4_700_000);
  });

  it("hapus setor/tarik ber-target menurunkan terkumpul", async () => {
    const { budi, target, setor, tgt, tab } = await siap();
    const d = await target();
    await setor(400_000, d.id);
    const baris = (await tab()).riwayat.find((r) => r.jenis === "simpan")!;
    expect((await budi.del(`/tabungan/${baris.id}`)).status).toBe(204);
    expect((await tgt(d.id)).terkumpul).toBe(0);
  });
});

describe("perbaikan review akhir", () => {
  it("I2: tenggat bukan tanggal kalender → 400 field tenggat; 29 Feb kabisat valid", async () => {
    const { budi, akun } = await siap();
    for (const tenggat of ["2026-02-30", "2026-13-01", "2027-02-29"]) {
      const r = await budi.post("/target-tabungan", { nama: "X", nominalTarget: 1000, tenggat, akunId: akun.BCA });
      expect(r.status).toBe(400);
      expect(Object.keys(r.body.errors)).toContain("tenggat");
    }
    expect((await budi.post("/target-tabungan", { nama: "X", nominalTarget: 1000, tenggat: "2028-02-29", akunId: akun.BCA })).status).toBe(201);
  });

  it("M2→I: targetId null di setor/tarik = tanpa target", async () => {
    const { budi, akun, target, tgt } = await siap();
    const d = await target();
    expect((await budi.post("/tabungan/setor", { akunId: akun.BCA, nominal: 100_000, targetId: null })).status).toBe(201);
    expect((await budi.post("/tabungan/tarik", { akunId: akun.BCA, nominal: 50_000, targetId: null })).status).toBe(201);
    expect((await tgt(d.id)).terkumpul).toBe(0);
  });

  /** Setor tutup periode 900.000 → target, tarik 900.000 dari target, lalu pengeluaran periode lama naik → target −500.000. */
  async function targetNegatif() {
    const t = await siap();
    const { budi, akun, makan, clock, target, tab } = t;
    const d = await target();
    const keluar = (await budi.post("/transaksi", { tipe: "keluar", akunId: akun.BCA, kategoriId: makan, nominal: 100_000, tanggal: "2026-10-26" })).body;
    clock.set("2026-11-25T03:00:00Z");
    await budi.post("/periode/mulai", { saldoAwal: [{ akunId: akun.BCA, saldo: 5_000_000 }] });
    const setorBca = (await tab()).riwayat.find((r) => r.jenis === "setor" && r.akunId === akun.BCA)!;
    await budi.put(`/tabungan/${setorBca.id}/target`, { targetId: d.id });
    expect((await t.tarik(4_900_000, d.id)).status).toBe(201);
    await budi.put(`/transaksi/${keluar.id}`, { tipe: "keluar", akunId: akun.BCA, kategoriId: makan, nominal: 600_000, tanggal: "2026-10-26" });
    return { ...t, d };
  }

  it("I1: terkumpul negatif tampil apa adanya dan dashboard konsisten dengan DTO", async () => {
    const { tgt, budi, d } = await targetNegatif();
    expect((await tgt(d.id)).terkumpul).toBe(-500_000);
    expect((await budi.get("/dashboard")).body.targetTabungan).toMatchObject({ aktif: 1, totalTerkumpul: -500_000 });
  });

  it("I1: pindah yang memperbaiki (tidak memperburuk) keadaan negatif tetap boleh", async () => {
    const { budi, tab, tgt, d, setor, akun } = await targetNegatif();
    await setor(100_000); // tanpa target
    const baris = (await tab()).riwayat.find((r) => r.jenis === "simpan")!;
    expect((await budi.put(`/tabungan/${baris.id}/target`, { targetId: d.id })).status).toBe(200);
    expect((await tgt(d.id)).terkumpul).toBe(-400_000);
    void akun;
  });

  it("I1: hapus setor ber-target yang membuat target negatif → 422", async () => {
    const { budi, target, setor, tarik, tab, tgt } = await siap();
    const d = await target();
    await setor(500_000, d.id);
    await tarik(300_000, d.id);
    const simpan = (await tab()).riwayat.find((r) => r.jenis === "simpan")!;
    const r = await budi.del(`/tabungan/${simpan.id}`);
    expect(r.status).toBe(422);
    expect((await tgt(d.id)).terkumpul).toBe(200_000);
  });

  it("I1: hapus setor tanpa target yang membuat belumDialokasikan negatif (akun bertarget) → 422", async () => {
    const { budi, target, setor, tarik, tab, belum } = await siap();
    await target();
    await setor(500_000);
    await tarik(300_000);
    const simpan = (await tab()).riwayat.find((r) => r.jenis === "simpan")!;
    expect((await budi.del(`/tabungan/${simpan.id}`)).status).toBe(422);
    expect(await belum()).toBe(200_000);
  });
});
