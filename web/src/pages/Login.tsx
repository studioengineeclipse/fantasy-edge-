// Recovery-token sign-in, replacing the Manus OAuth handoff.
//
// Also renders the SETUP REQUIRED state. This deployment's secrets are set in
// the hosting project, and a deployment without them must say so precisely
// rather than failing closed with an unexplained error — but it must still
// fail closed. Missing credentials never mean "allow".

import { FormEvent, useEffect, useState } from "react";
import { ChevronRight, KeyRound, ShieldAlert, ShieldCheck } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

type Health = { setupRequired: boolean; missing: string[]; aiEgress: string } | null;

/** Four distinct states — a key present is never reported as "AI on". */
const EGRESS_LABEL: Record<string, string> = {
  NO_MODEL_CAPABILITY: "deterministic only (no model configured)",
  CAPABILITY_PRESENT_EGRESS_DISABLED: "deterministic only — a model key is present but transmission is not authorized",
  MANUAL_EGRESS_ENABLED: "model answers on request only",
  AUTONOMOUS_EGRESS_ENABLED: "model answers on request and automatically during a draft",
  AUTHORITY_STALE: "deterministic only — the approved egress policy no longer matches this build",
};

export function Login({ onAuthenticated }: { onAuthenticated: () => void }) {
  const [token, setToken] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [health, setHealth] = useState<Health>(null);

  useEffect(() => {
    fetch("/api/health", { credentials: "include" })
      .then((response) => (response.ok ? response.json() : null))
      .then((body) => setHealth(body))
      .catch(() => setHealth(null));
  }, []);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const response = await fetch("/api/auth/login", {
        method: "POST",
        credentials: "include",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ token }),
      });
      if (!response.ok) {
        const body = await response.json().catch(() => null);
        throw new Error(body?.error?.code === "SETUP_REQUIRED"
          ? "This deployment has no operator credentials configured yet."
          : "Sign-in failed. Check the recovery token.");
      }
      setToken("");
      onAuthenticated();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Sign-in failed.");
    } finally {
      setBusy(false);
    }
  };

  if (health?.setupRequired) {
    return (
      <main className="flex min-h-dvh items-center justify-center bg-[#05080d] p-6">
        <section className="w-full max-w-lg border border-amber-300/25 bg-amber-300/[.04] p-6">
          <div className="flex items-center gap-3">
            <ShieldAlert className="h-6 w-6 text-amber-300" />
            <h1 className="text-lg font-black tracking-tight text-white">Setup required</h1>
          </div>
          <p className="mt-3 text-sm leading-6 text-amber-100/80">
            Fantasy Edge deployed successfully, but it has no operator credentials, so it is
            refusing all access rather than opening up. Set these environment variables in the
            hosting project, then redeploy — environment changes only apply to a new deployment.
          </p>
          <ul className="mt-4 space-y-1.5">
            {health.missing.map((name) => (
              <li key={name} className="border-l-2 border-amber-300/50 bg-black/20 px-3 py-2 font-mono text-xs text-amber-200">
                {name}
              </li>
            ))}
          </ul>
          <p className="mt-4 text-xs leading-5 text-slate-500">
            No value is ever displayed or logged here — only the variable names it is waiting for.
          </p>
        </section>
      </main>
    );
  }

  return (
    <main className="flex min-h-dvh items-center justify-center bg-[#05080d] p-6">
      <section className="w-full max-w-md border border-white/10 bg-[#080d15] p-6">
        <div className="flex items-center gap-3 border-b border-white/10 pb-4">
          <span className="grid h-10 w-10 place-items-center bg-[#72e0ff] text-lg font-black text-[#071017]">Ω</span>
          <div>
            <h1 className="text-lg font-black tracking-tight text-white">B1μ Fantasy Edge Ω</h1>
            <p className="text-[10px] font-bold uppercase tracking-[.13em] text-slate-500">Private workspace</p>
          </div>
        </div>

        <form onSubmit={submit} className="mt-5 space-y-3">
          <label className="block">
            <span className="mb-1.5 flex items-center gap-1.5 text-[10px] font-black uppercase tracking-[.13em] text-slate-400">
              <KeyRound className="h-3 w-3" /> Recovery access token
            </span>
            <Input
              type="password"
              autoComplete="current-password"
              value={token}
              onChange={(event) => setToken(event.target.value)}
              minLength={20}
              required
              className="rounded-none border-white/15 bg-black/30"
            />
          </label>
          <Button
            type="submit"
            disabled={busy}
            className="h-11 w-full rounded-none bg-[#72e0ff] font-bold text-[#071017] hover:bg-[#9eeaff]"
          >
            {busy ? "Verifying…" : "Enter Fantasy Edge"}
            <ChevronRight className="ml-1 h-4 w-4" />
          </Button>
          {error ? <p className="text-xs text-rose-300" role="alert">{error}</p> : null}
        </form>

        <p className="mt-5 flex gap-2 border-t border-white/10 pt-4 text-[11px] leading-5 text-slate-500">
          <ShieldCheck className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-400" />
          <span>
            Sleeper is read through a server-side proxy with a read-only allowlist. This workspace
            never writes to Sleeper and never asks for your Sleeper password.
            {health?.aiEgress ? ` AI: ${EGRESS_LABEL[health.aiEgress] ?? health.aiEgress}.` : ""}
          </span>
        </p>
      </section>
    </main>
  );
}
