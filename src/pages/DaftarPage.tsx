import { useState, type FormEvent } from "react";
import { useMutation } from "@tanstack/react-query";
import { Link, Navigate, useNavigate } from "react-router-dom";
import { Button } from "../components/ui/Button";
import { Input, PasswordInput } from "../components/ui/Input";
import { ErrorState, Skeleton } from "../components/ui/States";
import { useAuthStatus, useMe, useSetSession, type AuthResponse } from "../hooks/useAuth";
import { ApiError, send } from "../lib/api";

export default function DaftarPage() {
  const navigate = useNavigate();
  const status = useAuthStatus();
  const me = useMe(status.data?.perluSetup === false);
  const setSession = useSetSession();
  const [form, setForm] = useState({ nama: "", username: "", password: "", ulangi: "", kodeUndangan: "" });
  const [ulangiError, setUlangiError] = useState<string>();

  const daftar = useMutation({
    mutationFn: () =>
      send<AuthResponse>("POST", "/auth/daftar", {
        nama: form.nama,
        username: form.username,
        password: form.password,
        ...(form.kodeUndangan ? { kodeUndangan: form.kodeUndangan } : {}),
      }),
    meta: { ignore401: true },
    onSuccess: (res) => {
      setSession(res);
      navigate("/", { replace: true });
    },
  });

  if (me.data) return <Navigate to="/" replace />;
  if (status.isPending) return <Skeleton className="h-96" />;
  if (status.isError) return <ErrorState error={status.error} onRetry={() => status.refetch()} />;
  if (status.data.perluSetup) return <Navigate to="/setup" replace />;
  if (!status.data.bolehDaftar) return <Navigate to="/login" replace />;

  const err = daftar.error instanceof ApiError ? daftar.error : null;
  // Status di-cache seumur tab: kalau kode undangan baru diwajibkan, kolomnya tetap ditampilkan saat server menolaknya
  const kodeDitolak = Boolean(err?.errors?.kodeUndangan);
  const tampilKode = status.data.perluKodeUndangan || kodeDitolak;
  const pesanUmum = err && (!err.errors || !(err.errors.nama || err.errors.username || err.errors.password || kodeDitolak));
  const set = (key: keyof typeof form) => (e: { target: { value: string } }) =>
    setForm((f) => ({ ...f, [key]: e.target.value }));

  function submit(e: FormEvent) {
    e.preventDefault();
    if (form.password !== form.ulangi) {
      setUlangiError("Password tidak sama.");
      return;
    }
    setUlangiError(undefined);
    daftar.mutate();
  }

  return (
    <form onSubmit={submit} className="flex flex-col gap-4" noValidate>
      <div>
        <h1 className="text-xl font-bold">Buat akun</h1>
        <p className="text-sm text-stone-500">Akun baru berperan pengguna biasa.</p>
      </div>
      <Input label="Nama" autoComplete="name" value={form.nama} onChange={set("nama")} error={err?.errors?.nama} required />
      <Input
        label="Username"
        autoComplete="username"
        autoCapitalize="none"
        autoCorrect="off"
        value={form.username}
        onChange={set("username")}
        error={err?.errors?.username}
        hint="3–30 karakter: huruf kecil, angka, titik, atau garis bawah."
        required
      />
      <PasswordInput
        label="Password"
        autoComplete="new-password"
        value={form.password}
        onChange={set("password")}
        error={err?.errors?.password}
        hint="Minimal 8 karakter, berisi huruf dan angka."
        required
      />
      <PasswordInput
        label="Ulangi Password"
        autoComplete="new-password"
        value={form.ulangi}
        onChange={set("ulangi")}
        error={ulangiError}
        required
      />
      {tampilKode && (
        <Input
          label="Kode undangan"
          autoComplete="off"
          autoCapitalize="none"
          autoCorrect="off"
          value={form.kodeUndangan}
          onChange={set("kodeUndangan")}
          error={err?.errors?.kodeUndangan}
          required
        />
      )}
      {err && pesanUmum && (
        <p role="alert" className="rounded-xl bg-rose-50 px-3 py-2 text-sm font-medium text-keluar">
          {err.title}
        </p>
      )}
      <Button type="submit" block loading={daftar.isPending}>
        Buat akun
      </Button>
      <p className="text-center text-sm text-stone-500">
        Sudah punya akun?{" "}
        <Link to="/login" className="font-semibold text-brand-700 underline">
          Masuk
        </Link>
      </p>
    </form>
  );
}
