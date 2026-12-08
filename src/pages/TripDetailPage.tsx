import { useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, ArrowRight, Check, ChevronRight, Pencil, Plus, ReceiptText, Share2, Trash2, Undo2 } from "lucide-react";
import { Button, fokus } from "../components/ui/Button";
import { Card } from "../components/ui/Card";
import { ConfirmDialog } from "../components/ui/ConfirmDialog";
import { EmptyState, ErrorState, ListSkeleton } from "../components/ui/States";
import { useToast } from "../hooks/useToast";
import { invalidateKeuangan } from "../hooks/useTransaksi";
import { batalBayar, catatBayar, hapusTrip, tripKeys, useTrip, type Transfer, type Trip } from "../hooks/useTrip";
import { ApiError } from "../lib/api";
import { formatRupiah, formatTanggal } from "../lib/format";
import { talanganTrip } from "../lib/talangan";

const tombolLink = `inline-flex min-h-11 items-center gap-2 rounded-xl px-3 text-sm font-semibold text-brand-700 hover:bg-brand-50 ${fokus}`;

/** Teks ringkasan untuk grup WhatsApp. */
function teksBagikan(t: Trip): string {
  const nama = (id: string) => t.peserta.find((p) => p.id === id)?.nama ?? "?";
  const baris = [`*${t.nama}*`, `Total ${formatRupiah(t.total)} · ${t.peserta.length} orang`, ""];
  baris.push("Bagian tiap orang:");
  for (const p of t.peserta) baris.push(`• ${p.nama}: ${formatRupiah(p.bagian)} (bayar duluan ${formatRupiah(p.dibayar)})`);
  baris.push("");
  if (t.saran.length) {
    baris.push("Transfer:");
    for (const s of t.saran) baris.push(`• ${nama(s.dariId)} → ${nama(s.keId)}: ${formatRupiah(s.nominal)}`);
  } else baris.push("Semua sudah impas.");
  return baris.join("\n");
}

async function bagikanTeks(teks: string): Promise<"share" | "salin"> {
  if (navigator.share) {
    try {
      await navigator.share({ text: teks });
      return "share";
    } catch (e) {
      if (e instanceof DOMException && e.name === "AbortError") return "share";
    }
  }
  await navigator.clipboard.writeText(teks);
  return "salin";
}

function useAksi(trip: Trip) {
  const qc = useQueryClient();
  const toast = useToast();
  const selesai = (res: Trip & { peringatan?: string[] }, pesan: string) => {
    qc.setQueryData(tripKeys.detail(trip.id), res);
    invalidateKeuangan(qc);
    toast.show(pesan);
    for (const p of res.peringatan ?? []) toast.show(p, "peringatan");
  };
  const gagal = (e: Error) => toast.show(e instanceof ApiError ? e.title : "Gagal menyimpan.", "error");
  const lunas = useMutation({ mutationFn: (t: Transfer) => catatBayar(trip.id, t), onSuccess: (res) => selesai(res, "Pelunasan dicatat"), onError: gagal });
  const batal = useMutation({ mutationFn: (id: string) => batalBayar(trip.id, id), onSuccess: (res) => selesai(res, "Pelunasan dibatalkan"), onError: gagal });
  return { lunas, batal };
}

export default function TripDetailPage() {
  const { id } = useParams();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const toast = useToast();
  const q = useTrip(id);
  const [hapus, setHapus] = useState(false);
  const hapusMut = useMutation({
    mutationFn: () => hapusTrip(id!),
    onSuccess: () => {
      invalidateKeuangan(qc);
      toast.show("Trip dihapus");
      navigate("/trip", { replace: true });
    },
    onError: (e) => toast.show(e instanceof ApiError ? e.title : "Gagal menghapus.", "error"),
  });

  if (q.isPending) return <ListSkeleton rows={4} />;
  if (q.isError) return <ErrorState error={q.error} onRetry={() => q.refetch()} />;
  return (
    <>
      <Isi trip={q.data} onHapus={() => setHapus(true)} />
      <ConfirmDialog open={hapus} title="Hapus trip?" confirmLabel="Hapus" danger loading={hapusMut.isPending} onConfirm={() => hapusMut.mutate()} onClose={() => setHapus(false)}>
        Semua nota, pelunasan, dan transaksi yang dibuat trip ini ikut terhapus.
      </ConfirmDialog>
    </>
  );
}

function Isi({ trip: t, onHapus }: { trip: Trip; onHapus: () => void }) {
  const toast = useToast();
  const { lunas, batal } = useAksi(t);
  const nama = (pid: string) => {
    const p = t.peserta.find((x) => x.id === pid);
    return p ? (p.saya ? `${p.nama} (kamu)` : p.nama) : "?";
  };
  const sayaId = t.peserta.find((p) => p.saya)?.id;
  const sibuk = lunas.isPending || batal.isPending;

  async function bagikan() {
    try {
      if ((await bagikanTeks(teksBagikan(t))) === "salin") toast.show("Ringkasan disalin, tempel di grup WhatsApp");
    } catch {
      toast.show("Gagal membagikan ringkasan.", "error");
    }
  }

  return (
    <div className="flex flex-col gap-5">
      <header className="sticky top-0 z-10 -mx-4 flex min-h-14 items-center gap-2 border-b border-garis bg-white px-2 lg:static lg:mx-0 lg:border-0 lg:bg-transparent lg:px-0">
        <Link to="/trip" aria-label="Kembali" className={`flex size-11 items-center justify-center rounded-xl text-stone-500 hover:bg-brand-50 ${fokus}`}>
          <ArrowLeft className="size-5" aria-hidden />
        </Link>
        <div className="min-w-0 flex-1">
          <h1 className="truncate text-xl font-bold">{t.nama}</h1>
          <p className="text-xs text-stone-500">
            {formatTanggal(t.tanggal)} · total {formatRupiah(t.total)}
          </p>
          <p className="text-xs text-stone-500">
            Bagianmu {formatRupiah(t.bagianSaya)}
            {talanganTrip(t) > 0 && ` · Talangan ${formatRupiah(talanganTrip(t))}`}
          </p>
        </div>
        <Link to={`/trip/${t.id}/ubah`} aria-label="Ubah trip" className={`flex size-11 items-center justify-center rounded-xl text-stone-500 hover:bg-brand-50 ${fokus}`}>
          <Pencil className="size-5" aria-hidden />
        </Link>
        <Button variant="danger" onClick={onHapus} aria-label="Hapus trip">
          <Trash2 className="size-5" aria-hidden />
        </Button>
      </header>

      {t.nota.length === 0 ? (
        <EmptyState
          icon={ReceiptText}
          title="Belum ada nota. Catat tiap pembayaran: siapa yang bayar dan item dipakai siapa."
          action={
            <Link to={`/trip/${t.id}/nota/baru`} className={tombolLink}>
              <Plus className="size-5" aria-hidden /> Tambah nota
            </Link>
          }
        />
      ) : (
        <>
          <section className="flex flex-col gap-2">
            <div className="flex items-center justify-between px-1">
              <h2 className="text-sm font-bold text-stone-500">Siapa transfer ke siapa</h2>
              <Button variant="ghost" onClick={bagikan}>
                <Share2 className="size-4" aria-hidden /> Bagikan
              </Button>
            </div>
            {t.saran.length === 0 ? (
              <Card className="flex items-center gap-2 p-4 text-sm font-semibold text-masuk">
                <Check className="size-5" aria-hidden /> Semua sudah impas.
              </Card>
            ) : (
              <Card className="divide-y divide-garis overflow-hidden">
                {t.saran.map((s) => (
                  <div key={`${s.dariId}-${s.keId}`} className="flex min-h-16 items-center gap-3 px-4 py-2">
                    <div className="min-w-0 flex-1">
                      <p className="flex flex-wrap items-center gap-1 text-sm font-semibold">
                        <span className={s.dariId === sayaId ? "text-keluar" : ""}>{nama(s.dariId)}</span>
                        <ArrowRight className="size-4 text-stone-400" aria-label="transfer ke" />
                        <span className={s.keId === sayaId ? "text-masuk" : ""}>{nama(s.keId)}</span>
                      </p>
                      <p className="text-base font-bold">{formatRupiah(s.nominal)}</p>
                    </div>
                    <Button variant="secondary" kirim disabled={sibuk} loading={lunas.isPending && lunas.variables === s} onClick={() => lunas.mutate(s)}>
                      <Check className="size-4" aria-hidden /> Lunas
                    </Button>
                  </div>
                ))}
              </Card>
            )}
            <p className="px-1 text-xs text-stone-500">
              Tandai lunas setelah uang benar-benar ditransfer. Yang melibatkanmu tercatat sebagai pemasukan atau pengeluaran di {t.akunNama}.
            </p>
          </section>

          <section className="flex flex-col gap-2">
            <h2 className="px-1 text-sm font-bold text-stone-500">Per orang</h2>
            <Card className="divide-y divide-garis overflow-hidden">
              {t.peserta.map((p) => (
                <div key={p.id} className="flex min-h-14 items-center gap-3 px-4 py-2">
                  <div className="min-w-0 flex-1">
                    <p className="truncate font-semibold">
                      {p.nama}
                      {p.saya && <span className="font-normal text-stone-400"> (kamu)</span>}
                    </p>
                    <p className="text-sm text-stone-500">
                      Bayar {formatRupiah(p.dibayar)} · bagian {formatRupiah(p.bagian)}
                    </p>
                  </div>
                  <span className={`shrink-0 text-sm font-bold ${p.sisa > 0 ? "text-masuk" : p.sisa < 0 ? "text-keluar" : "text-stone-400"}`}>
                    {p.sisa > 0 ? `terima ${formatRupiah(p.sisa)}` : p.sisa < 0 ? `kurang ${formatRupiah(-p.sisa)}` : "impas"}
                  </span>
                </div>
              ))}
            </Card>
          </section>

          {t.bayar.length > 0 && (
            <section className="flex flex-col gap-2">
              <h2 className="px-1 text-sm font-bold text-stone-500">Sudah lunas</h2>
              <Card className="divide-y divide-garis overflow-hidden">
                {t.bayar.map((b) => (
                  <div key={b.id} className="flex min-h-14 items-center gap-3 px-4 py-2">
                    <div className="min-w-0 flex-1">
                      <p className="flex flex-wrap items-center gap-1 text-sm font-semibold">
                        {nama(b.dariId)} <ArrowRight className="size-4 text-stone-400" aria-label="ke" /> {nama(b.keId)}
                      </p>
                      <p className="text-sm text-stone-500">
                        {formatRupiah(b.nominal)} · {formatTanggal(b.tanggal)}
                      </p>
                    </div>
                    <Button variant="ghost" kirim disabled={sibuk} loading={batal.isPending && batal.variables === b.id} onClick={() => batal.mutate(b.id)} aria-label={`Batalkan pelunasan ${nama(b.dariId)} ke ${nama(b.keId)}`}>
                      <Undo2 className="size-4" aria-hidden /> Batal
                    </Button>
                  </div>
                ))}
              </Card>
            </section>
          )}
        </>
      )}

      {t.nota.length > 0 && (
        <section className="flex flex-col gap-2">
          <div className="flex items-center justify-between px-1">
            <h2 className="text-sm font-bold text-stone-500">Nota ({t.nota.length})</h2>
            <Link to={`/trip/${t.id}/nota/baru`} className={tombolLink}>
              <Plus className="size-5" aria-hidden /> Nota
            </Link>
          </div>
          <Card className="divide-y divide-garis overflow-hidden">
            {t.nota.map((n) => (
              <Link key={n.id} to={`/trip/${t.id}/nota/${n.id}/ubah`} className={`flex min-h-16 items-center gap-3 px-4 py-3 hover:bg-brand-50 ${fokus}`}>
                <div className="min-w-0 flex-1">
                  <p className="truncate font-semibold">{n.nama}</p>
                  <p className="text-sm text-stone-500">
                    {formatTanggal(n.tanggal)} · dibayar {nama(n.pembayarId)} · {n.items.length} item
                    {sayaId && n.bagian[sayaId] ? ` · bagianmu ${formatRupiah(n.bagian[sayaId])}` : ""}
                  </p>
                </div>
                <span className="shrink-0 text-sm font-bold">{formatRupiah(n.total)}</span>
                <ChevronRight className="size-5 shrink-0 text-stone-400" aria-hidden />
              </Link>
            ))}
          </Card>
        </section>
      )}
    </div>
  );
}
