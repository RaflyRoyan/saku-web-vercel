import { useState, type FormEvent } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Plus, X } from "lucide-react";
import { KategoriBertingkat } from "../components/keuangan/KategoriBertingkat";
import { Button, fokus } from "../components/ui/Button";
import { ChipPicker } from "../components/ui/ChipPicker";
import { FormError } from "../components/ui/FormError";
import { Input } from "../components/ui/Input";
import { ErrorState, ListSkeleton } from "../components/ui/States";
import { akunUntukForm, useAkun, useKategori } from "../hooks/useMaster";
import { useNamaPeserta } from "../hooks/useSplit";
import { useToast } from "../hooks/useToast";
import { invalidateKeuangan } from "../hooks/useTransaksi";
import { simpanTrip, useTrip, type Trip, type TripInput } from "../hooks/useTrip";
import { ApiError } from "../lib/api";
import { hariIni } from "../lib/format";

function Form({ edit }: { edit?: Trip }) {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const toast = useToast();
  const akun = useAkun(true);
  const kategori = useKategori(true);
  const namaLama = useNamaPeserta();
  const [form, setForm] = useState<TripInput>(() =>
    edit
      ? { nama: edit.nama, tanggal: edit.tanggal, akunId: edit.akunId, kategoriId: edit.kategoriId, peserta: edit.peserta.map((p) => ({ id: p.id, nama: p.nama, saya: p.saya })) }
      : { nama: "", tanggal: hariIni(), akunId: "", kategoriId: "", peserta: [{ nama: "Saya", saya: true }] },
  );
  const [baru, setBaru] = useState("");
  // Peserta yang sudah ada di nota / pelunasan tidak bisa dihapus (server menolak 422)
  const terpakai = new Set((edit?.peserta ?? []).filter((p) => p.dibayar || p.bagian || p.dikirim || p.diterima).map((p) => p.id));
  const dipakai = new Set(form.peserta.map((p) => p.nama.toLowerCase()));

  const simpan = useMutation({
    mutationFn: () => simpanTrip(form, edit?.id),
    onSuccess: (res) => {
      invalidateKeuangan(qc);
      toast.show(edit ? "Trip disimpan" : "Trip dibuat. Tambahkan nota pertama.");
      navigate(`/trip/${res.id}`, { replace: true });
    },
  });
  const fe = simpan.error instanceof ApiError ? simpan.error.errors : undefined;

  function tambah(e?: FormEvent) {
    e?.preventDefault();
    const n = baru.trim();
    if (!n || dipakai.has(n.toLowerCase())) return;
    setForm((f) => ({ ...f, peserta: [...f.peserta, { nama: n, saya: false }] }));
    setBaru("");
  }

  if (akun.isPending || kategori.isPending) return <ListSkeleton rows={4} />;
  const akunOptions = akunUntukForm(akun.data ?? [], [edit?.akunId]).map((a) => ({ value: a.id, label: a.nama }));
  const kategoriKeluar = (kategori.data ?? []).filter((k) => k.tipe === "keluar" && !k.kodeSistem && (k.aktif || k.id === edit?.kategoriId));

  return (
    <div className="flex flex-col gap-5">
      <header className="sticky top-0 z-10 -mx-4 flex min-h-14 items-center gap-2 border-b border-garis bg-white px-2 lg:static lg:mx-0 lg:border-0 lg:bg-transparent lg:px-0">
        <button
          type="button"
          onClick={() => navigate(edit ? `/trip/${edit.id}` : "/trip")}
          aria-label="Batal"
          className={`flex size-11 items-center justify-center rounded-xl text-stone-500 hover:bg-brand-50 ${fokus}`}
        >
          <X className="size-5" aria-hidden />
        </button>
        <h1 className="flex-1 text-xl font-bold">{edit ? "Ubah trip" : "Trip baru"}</h1>
      </header>

      <Input label="Nama trip" value={form.nama} maxLength={60} placeholder="mis. Liburan ke Malang" onChange={(e) => setForm((f) => ({ ...f, nama: e.target.value }))} error={fe?.nama} />
      <Input label="Tanggal" type="date" value={form.tanggal ?? ""} onChange={(e) => setForm((f) => ({ ...f, tanggal: e.target.value }))} error={fe?.tanggal} />

      <div className="flex flex-col gap-2">
        <p className="text-sm font-medium text-stone-500">Siapa saja yang ikut?</p>
        <div className="flex flex-wrap gap-2">
          {form.peserta.map((p, i) => (
            <span key={p.id ?? `baru-${i}`} className="inline-flex min-h-9 items-center gap-1 rounded-full border border-garis bg-white pr-1 pl-3 text-sm font-semibold">
              {p.nama}
              {p.saya ? (
                <span className="pr-2 text-xs font-medium text-stone-400">(kamu)</span>
              ) : p.id && terpakai.has(p.id) ? (
                <span className="pr-2 text-xs font-medium text-stone-400">(ada di nota)</span>
              ) : (
                <button
                  type="button"
                  aria-label={`Hapus ${p.nama}`}
                  onClick={() => setForm((f) => ({ ...f, peserta: f.peserta.filter((_, j) => j !== i) }))}
                  className={`flex size-7 items-center justify-center rounded-full text-stone-400 hover:bg-rose-50 hover:text-keluar ${fokus}`}
                >
                  <X className="size-4" aria-hidden />
                </button>
              )}
            </span>
          ))}
        </div>
        {fe?.peserta && <p className="text-sm text-keluar">{fe.peserta[0]}</p>}
        {form.peserta.map((_, i) => fe?.[`peserta.${i}.nama`] && <p key={i} className="text-sm text-keluar">{fe[`peserta.${i}.nama`][0]}</p>)}
        <form className="flex items-end gap-2" onSubmit={tambah}>
          <div className="flex-1">
            <Input label="Tambah orang" value={baru} maxLength={40} list="nama-peserta-trip" placeholder="Nama" onChange={(e) => setBaru(e.target.value)} />
            <datalist id="nama-peserta-trip">
              {(namaLama.data ?? []).filter((n) => !dipakai.has(n.toLowerCase())).map((n) => (
                <option key={n} value={n} />
              ))}
            </datalist>
          </div>
          <Button variant="secondary" type="button" onClick={() => tambah()} disabled={!baru.trim() || dipakai.has(baru.trim().toLowerCase())} aria-label="Tambah orang">
            <Plus className="size-5" aria-hidden />
          </Button>
        </form>
      </div>

      <ChipPicker
        label="Akun untuk terima & kirim pelunasan"
        scroll
        value={form.akunId || null}
        options={akunOptions}
        onChange={(v) => setForm((f) => ({ ...f, akunId: v }))}
        error={fe?.akunId}
      />
      <div className="flex flex-col gap-1">
        <KategoriBertingkat kategori={kategoriKeluar} value={form.kategoriId || null} onChange={(v) => setForm((f) => ({ ...f, kategoriId: v ?? "" }))} error={fe?.kategoriId} />
        <p className="text-xs text-stone-500">Dipakai saat kamu mentransfer bagianmu ke teman yang sudah membayar duluan.</p>
      </div>

      {!fe && <FormError error={simpan.error} />}
      <div className="sticky bottom-20 z-10 rounded-2xl border border-garis bg-white p-3 shadow-lg lg:bottom-4">
        <Button block kirim loading={simpan.isPending} onClick={() => simpan.mutate()}>
          Simpan
        </Button>
      </div>
    </div>
  );
}

export default function TripFormPage() {
  const { id } = useParams();
  const q = useTrip(id);
  if (!id) return <Form />;
  if (q.isPending) return <ListSkeleton rows={4} />;
  if (q.isError) return <ErrorState error={q.error} onRetry={() => q.refetch()} />;
  return <Form edit={q.data} />;
}
