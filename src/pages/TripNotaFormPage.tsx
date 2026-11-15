import { useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Plus, Trash2, Users, X } from "lucide-react";
import { KategoriBertingkat } from "../components/keuangan/KategoriBertingkat";
import { Button, fokus } from "../components/ui/Button";
import { ChipPicker } from "../components/ui/ChipPicker";
import { ConfirmDialog } from "../components/ui/ConfirmDialog";
import { FormError } from "../components/ui/FormError";
import { Input } from "../components/ui/Input";
import { MoneyInput } from "../components/ui/MoneyInput";
import { ErrorState, ListSkeleton } from "../components/ui/States";
import { akunUntukForm, useAkun, useKategori } from "../hooks/useMaster";
import { useToast } from "../hooks/useToast";
import { invalidateKeuangan } from "../hooks/useTransaksi";
import { hapusNota, simpanNota, tripKeys, useTrip, type NotaInput, type Trip, type TripNota } from "../hooks/useTrip";
import { ApiError } from "../lib/api";
import { formatRupiah, hariIni } from "../lib/format";
import { hitungBagian } from "../lib/splitHitung";

function Form({ trip, edit }: { trip: Trip; edit?: TripNota }) {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const toast = useToast();
  const akun = useAkun(true);
  const kategori = useKategori(true);
  const saya = trip.peserta.find((p) => p.saya)!;
  const semua = trip.peserta.map((p) => p.id);
  const [form, setForm] = useState<NotaInput>(() =>
    edit
      ? {
          nama: edit.nama,
          tanggal: edit.tanggal,
          pembayarId: edit.pembayarId,
          akunId: edit.akunId ?? trip.akunId,
          kategoriId: edit.kategoriId ?? trip.kategoriId,
          pajak: edit.pajak,
          servis: edit.servis,
          diskon: edit.diskon,
          items: edit.items.map((it) => ({ nama: it.nama, qty: it.qty, harga: it.harga, peserta: it.peserta })),
        }
      : {
          nama: "",
          tanggal: hariIni(),
          pembayarId: saya.id,
          akunId: trip.akunId,
          kategoriId: trip.kategoriId,
          pajak: 0,
          servis: 0,
          diskon: 0,
          items: [{ nama: "", qty: 1, harga: 0, peserta: semua }],
        },
  );
  const bayarSaya = form.pembayarId === saya.id;

  const simpan = useMutation({
    mutationFn: () => simpanNota(trip.id, { ...form, akunId: bayarSaya ? form.akunId : undefined, kategoriId: bayarSaya ? form.kategoriId : undefined }, edit?.id),
    onSuccess: (res) => {
      qc.setQueryData(tripKeys.detail(trip.id), res);
      invalidateKeuangan(qc);
      toast.show("Nota disimpan");
      for (const p of res.peringatan) toast.show(p, "peringatan");
      navigate(`/trip/${trip.id}`, { replace: true });
    },
  });
  const fe = simpan.error instanceof ApiError ? simpan.error.errors : undefined;
  const [hapus, setHapus] = useState(false);
  const hapusMut = useMutation({
    mutationFn: () => hapusNota(trip.id, edit!.id),
    onSuccess: (res) => {
      qc.setQueryData(tripKeys.detail(trip.id), res);
      invalidateKeuangan(qc);
      toast.show("Nota dihapus");
      navigate(`/trip/${trip.id}`, { replace: true });
    },
    onError: (e) => toast.show(e instanceof ApiError ? e.title : "Gagal menghapus.", "error"),
  });

  const setItem = (i: number, changes: Partial<NotaInput["items"][number]>) => setForm((f) => ({ ...f, items: f.items.map((it, j) => (j === i ? { ...it, ...changes } : it)) }));
  const togglePemakai = (i: number, id: string) =>
    setForm((f) => ({
      ...f,
      items: f.items.map((it, j) => (j !== i ? it : { ...it, peserta: it.peserta.includes(id) ? it.peserta.filter((x) => x !== id) : semua.filter((x) => x === id || it.peserta.includes(x)) })),
    }));

  // Pratinjau bagian; server tetap sumber kebenaran (sisa pembulatan ke pembayar)
  const indeks = new Map(semua.map((id, i) => [id, i]));
  const { subtotal, total, nominal } = (() => {
    const items = form.items.map((it) => ({ harga: it.harga, peserta: it.peserta.map((p) => indeks.get(p) ?? -1) }));
    const hasil = hitungBagian({ ...form, items }, semua.length, indeks.get(form.pembayarId) ?? 0);
    return { ...hasil, subtotal: form.items.reduce((a, it) => a + it.harga, 0) };
  })();

  if (akun.isPending || kategori.isPending) return <ListSkeleton rows={4} />;
  const akunOptions = akunUntukForm(akun.data ?? [], [edit?.akunId, trip.akunId]).map((a) => ({ value: a.id, label: a.nama }));
  const kategoriKeluar = (kategori.data ?? []).filter((k) => k.tipe === "keluar" && !k.kodeSistem && (k.aktif || k.id === edit?.kategoriId));

  return (
    <div className="flex flex-col gap-5">
      <header className="sticky top-0 z-10 -mx-4 flex min-h-14 items-center gap-2 border-b border-garis bg-white px-2 lg:static lg:mx-0 lg:border-0 lg:bg-transparent lg:px-0">
        <button type="button" onClick={() => navigate(`/trip/${trip.id}`)} aria-label="Batal" className={`flex size-11 items-center justify-center rounded-xl text-stone-500 hover:bg-brand-50 ${fokus}`}>
          <X className="size-5" aria-hidden />
        </button>
        <div className="min-w-0 flex-1">
          <h1 className="text-xl font-bold">{edit ? "Ubah nota" : "Nota baru"}</h1>
          <p className="truncate text-xs text-stone-500">{trip.nama}</p>
        </div>
        {edit && (
          <Button variant="danger" onClick={() => setHapus(true)} aria-label="Hapus nota">
            <Trash2 className="size-5" aria-hidden />
          </Button>
        )}
      </header>
      {edit && (
        <ConfirmDialog open={hapus} title="Hapus nota?" confirmLabel="Hapus" danger loading={hapusMut.isPending} onConfirm={() => hapusMut.mutate()} onClose={() => setHapus(false)}>
          {edit.transaksiId ? `Transaksi pengeluaran ${formatRupiah(edit.total)} ikut terhapus. ` : ""}Saran transfer dihitung ulang.
        </ConfirmDialog>
      )}

      <Input label="Nama nota" value={form.nama} maxLength={60} placeholder="mis. Makan malam" onChange={(e) => setForm((f) => ({ ...f, nama: e.target.value }))} error={fe?.nama} />
      <Input label="Tanggal" type="date" value={form.tanggal ?? ""} onChange={(e) => setForm((f) => ({ ...f, tanggal: e.target.value }))} error={fe?.tanggal} />
      <ChipPicker
        label="Siapa yang bayar?"
        value={form.pembayarId}
        options={trip.peserta.map((p) => ({ value: p.id, label: p.saya ? `${p.nama} (kamu)` : p.nama }))}
        onChange={(v) => setForm((f) => ({ ...f, pembayarId: v }))}
        error={fe?.pembayarId}
      />
      {bayarSaya && (
        <>
          <ChipPicker label="Dibayar dari akun" scroll value={form.akunId || null} options={akunOptions} onChange={(v) => setForm((f) => ({ ...f, akunId: v }))} error={fe?.akunId} />
          <KategoriBertingkat kategori={kategoriKeluar} value={form.kategoriId || null} onChange={(v) => setForm((f) => ({ ...f, kategoriId: v ?? "" }))} error={fe?.kategoriId} />
        </>
      )}

      <section className="flex flex-col gap-3">
        <h2 className="text-sm font-bold text-stone-500">Rincian & siapa yang pakai</h2>
        {fe?.items && <p className="text-sm text-keluar">{fe.items[0]}</p>}
        {form.items.map((it, i) => (
          <div key={i} className="flex flex-col gap-3 rounded-2xl border border-garis bg-white p-3">
            <div className="flex items-start gap-2">
              <div className="flex-1">
                <Input label={`Item ${i + 1}`} value={it.nama} maxLength={80} placeholder="mis. Sewa villa" onChange={(e) => setItem(i, { nama: e.target.value })} error={fe?.[`items.${i}.nama`]} />
              </div>
              <button
                type="button"
                aria-label={`Hapus item ${i + 1}`}
                onClick={() => setForm((f) => ({ ...f, items: f.items.filter((_, j) => j !== i) }))}
                className={`mt-7 flex size-11 items-center justify-center rounded-xl text-stone-400 hover:bg-rose-50 hover:text-keluar ${fokus}`}
              >
                <Trash2 className="size-5" aria-hidden />
              </button>
            </div>
            <div className="grid grid-cols-[5rem_1fr] gap-2">
              <Input
                label="Qty"
                inputMode="numeric"
                value={String(it.qty)}
                onChange={(e) => setItem(i, { qty: Math.max(1, Number(e.target.value.replace(/\D/g, "")) || 1) })}
                error={fe?.[`items.${i}.qty`]}
              />
              <MoneyInput label="Harga total" value={it.harga || null} onChange={(v) => setItem(i, { harga: v ?? 0 })} error={fe?.[`items.${i}.harga`]} />
            </div>
            <div className="flex flex-wrap gap-2" role="group" aria-label={`Pemakai ${it.nama || `item ${i + 1}`}`}>
              {trip.peserta.map((p) => {
                const aktif = it.peserta.includes(p.id);
                return (
                  <button
                    key={p.id}
                    type="button"
                    aria-pressed={aktif}
                    onClick={() => togglePemakai(i, p.id)}
                    className={`min-h-9 rounded-full border px-3 text-sm font-semibold ${fokus} ${aktif ? "border-brand-700 bg-brand-50 text-brand-700" : "border-garis bg-white text-stone-500"}`}
                  >
                    {p.nama}
                  </button>
                );
              })}
              <button
                type="button"
                onClick={() => setItem(i, { peserta: it.peserta.length === semua.length ? [] : semua })}
                className={`inline-flex min-h-9 items-center gap-1 rounded-full px-3 text-sm font-semibold text-brand-700 hover:bg-brand-50 ${fokus}`}
              >
                <Users className="size-4" aria-hidden /> {it.peserta.length === semua.length ? "Kosongkan" : "Semua"}
              </button>
            </div>
            {fe?.[`items.${i}.peserta`] && <p className="text-sm text-keluar">{fe[`items.${i}.peserta`][0]}</p>}
          </div>
        ))}
        <Button variant="secondary" onClick={() => setForm((f) => ({ ...f, items: [...f.items, { nama: "", qty: 1, harga: 0, peserta: semua }] }))}>
          <Plus className="size-5" aria-hidden /> Tambah item
        </Button>
      </section>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <MoneyInput label="Pajak" value={form.pajak || null} onChange={(v) => setForm((f) => ({ ...f, pajak: v ?? 0 }))} error={fe?.pajak} />
        <MoneyInput label="Servis" value={form.servis || null} onChange={(v) => setForm((f) => ({ ...f, servis: v ?? 0 }))} error={fe?.servis} />
        <MoneyInput label="Diskon" value={form.diskon || null} onChange={(v) => setForm((f) => ({ ...f, diskon: v ?? 0 }))} error={fe?.diskon} />
      </div>

      <div className="flex flex-col gap-1 rounded-2xl bg-brand-50 px-4 py-3 text-sm">
        <div className="flex justify-between text-stone-500">
          <span>Subtotal</span>
          <span>{formatRupiah(subtotal)}</span>
        </div>
        {trip.peserta.map((p, i) =>
          nominal[i] ? (
            <div key={p.id} className="flex justify-between">
              <span>
                Bagian {p.nama}
                {p.saya && <span className="text-stone-400"> (kamu)</span>}
              </span>
              <span className="font-semibold">{formatRupiah(nominal[i])}</span>
            </div>
          ) : null,
        )}
        <div className="mt-1 flex justify-between border-t border-brand-200 pt-1 text-base">
          <span className="font-bold">Total</span>
          <span className="font-bold">{formatRupiah(total)}</span>
        </div>
      </div>

      {!fe && <FormError error={simpan.error} />}
      <div className="sticky bottom-20 z-10 rounded-2xl border border-garis bg-white p-3 shadow-lg lg:bottom-4">
        <Button block kirim loading={simpan.isPending} onClick={() => simpan.mutate()}>
          Simpan nota
        </Button>
      </div>
    </div>
  );
}

export default function TripNotaFormPage() {
  const { id, nid } = useParams();
  const q = useTrip(id);
  if (q.isPending) return <ListSkeleton rows={4} />;
  if (q.isError) return <ErrorState error={q.error} onRetry={() => q.refetch()} />;
  const edit = nid ? q.data.nota.find((n) => n.id === nid) : undefined;
  if (nid && !edit) return <ErrorState error={new ApiError(404, "Nota tidak ditemukan.")} onRetry={() => q.refetch()} />;
  return <Form trip={q.data} edit={edit} />;
}
