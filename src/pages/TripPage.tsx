import { Link } from "react-router-dom";
import { ChevronRight, Plane, Plus } from "lucide-react";
import PageHeader from "../components/layout/PageHeader";
import { fokus } from "../components/ui/Button";
import { Card } from "../components/ui/Card";
import { EmptyState, ErrorState, ListSkeleton } from "../components/ui/States";
import { useTripList } from "../hooks/useTrip";
import { formatRupiah, formatTanggal } from "../lib/format";

const tombolBaru = `inline-flex min-h-11 items-center gap-2 rounded-xl bg-brand-700 px-4 text-sm font-semibold text-white hover:bg-brand-800 ${fokus}`;

export default function TripPage() {
  const q = useTripList();

  return (
    <>
      <PageHeader
        title="Trip"
        action={
          <Link to="/trip/baru" className={tombolBaru}>
            <Plus className="size-5" aria-hidden /> Trip baru
          </Link>
        }
      />
      {q.isPending ? (
        <ListSkeleton rows={3} />
      ) : q.isError ? (
        <ErrorState error={q.error} onRetry={() => q.refetch()} />
      ) : q.data.length === 0 ? (
        <EmptyState icon={Plane} title="Belum ada trip. Catat nota dari beberapa pembayar, Saku hitung siapa transfer ke siapa." />
      ) : (
        <Card className="divide-y divide-garis overflow-hidden">
          {q.data.map((t) => (
            <Link key={t.id} to={`/trip/${t.id}`} className={`flex min-h-16 items-center gap-3 px-4 py-3 hover:bg-brand-50 ${fokus}`}>
              <div className="min-w-0 flex-1">
                <p className="truncate font-bold">{t.nama}</p>
                <p className="text-sm text-stone-500">
                  {formatTanggal(t.tanggal)} · {t.jumlahPeserta} orang · {t.jumlahNota} nota · {formatRupiah(t.total)}
                </p>
              </div>
              {t.jumlahNota === 0 ? null : t.belumLunas.jumlah > 0 ? (
                <span className="shrink-0 rounded-full bg-amber-50 px-2.5 py-1 text-xs font-semibold text-amber-800">{t.belumLunas.jumlah} transfer</span>
              ) : (
                <span className="shrink-0 rounded-full bg-emerald-50 px-2.5 py-1 text-xs font-semibold text-masuk">Impas</span>
              )}
              <ChevronRight className="size-5 shrink-0 text-stone-400" aria-hidden />
            </Link>
          ))}
        </Card>
      )}
    </>
  );
}
