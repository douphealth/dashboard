import type { ReactNode } from "react";
import { cn } from "@/lib/utils";
import type { Tone } from "@/lib/controlRoom/model";
import type { AdapterStatus } from "@/lib/controlRoom/types";
import { snapshotAge } from "@/lib/snapshotCache";

const TONE: Record<Tone, string> = {
  good: "border-success/40 bg-success/10 text-success",
  warn: "border-warning/50 bg-warning/10 text-warning",
  bad: "border-destructive/50 bg-destructive/10 text-destructive",
  unknown: "border-dashed border-muted-foreground/50 bg-transparent text-muted-foreground",
  neutral: "border-border bg-muted/40 text-muted-foreground",
};

/** A status label that never relies on colour alone: the text says the state. */
export function Pill({
  tone,
  children,
  title,
}: {
  tone: Tone;
  children: ReactNode;
  title?: string;
}) {
  return (
    <span
      title={title}
      className={cn(
        "inline-flex max-w-full items-center gap-1 truncate rounded-md border px-1.5 py-0.5 text-[11px] font-semibold leading-4",
        TONE[tone],
      )}
    >
      {children}
    </span>
  );
}

const intFmt = new Intl.NumberFormat("en");
const compact = new Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 1 });

/** null renders as an em dash labelled "not observed"; 0 renders as 0. */
export function Num({
  value,
  format = "int",
  title,
}: {
  value: number | null | undefined;
  format?: "int" | "compact" | "pct" | "pct1" | "hours" | "dec1";
  title?: string;
}) {
  if (value === null || value === undefined || !Number.isFinite(value)) {
    return (
      <span className="text-muted-foreground" title={title ?? "Not observed (no data is not zero)"}>
        —<span className="sr-only">not observed</span>
      </span>
    );
  }
  const text =
    format === "pct"
      ? `${(value * 100).toFixed(1)}%`
      : format === "pct1"
        ? `${value > 0 ? "+" : ""}${value.toFixed(1)}%`
        : format === "hours"
          ? value < 48
            ? `${value.toFixed(value < 10 ? 1 : 0)} h`
            : `${(value / 24).toFixed(1)} d`
          : format === "compact"
            ? compact.format(value)
            : format === "dec1"
              ? value.toFixed(1)
              : intFmt.format(Math.round(value));
  return (
    <span className="tabular-nums" title={title}>
      {text}
    </span>
  );
}

export function SectionTitle({
  children,
  hint,
  id,
}: {
  children: ReactNode;
  hint?: ReactNode;
  id?: string;
}) {
  return (
    <div className="mb-2 flex flex-wrap items-baseline justify-between gap-2">
      <h2
        id={id}
        className="text-[11px] font-bold uppercase tracking-[0.18em] text-muted-foreground"
      >
        {children}
      </h2>
      {hint && <div className="text-[11px] text-muted-foreground">{hint}</div>}
    </div>
  );
}

export function SourceLine({ children }: { children: ReactNode }) {
  return <p className="mt-2 text-[11px] leading-4 text-muted-foreground">{children}</p>;
}

const ADAPTER_TONE: Record<AdapterStatus["state"], Tone> = {
  live: "good",
  partial: "warn",
  not_connected: "unknown",
  error: "bad",
};
const ADAPTER_LABEL: Record<AdapterStatus["state"], string> = {
  live: "Live",
  partial: "Partial",
  not_connected: "Not connected",
  error: "Error",
};

export function AdapterPill({
  adapter,
  savedAt,
}: {
  adapter: AdapterStatus | null | undefined;
  savedAt?: number | null;
}) {
  if (!adapter) return <Pill tone="unknown">Not loaded</Pill>;
  return (
    <Pill
      tone={savedAt ? "neutral" : ADAPTER_TONE[adapter.state]}
      title={adapter.errors.join(" · ") || undefined}
    >
      {savedAt ? `Saved copy · ${snapshotAge(savedAt)}` : ADAPTER_LABEL[adapter.state]}
    </Pill>
  );
}

/** Honest empty state: what is missing, why, and the exact next step. */
export function Missing({
  title,
  why,
  next,
  owner,
}: {
  title: string;
  why: ReactNode;
  next?: ReactNode;
  owner?: string;
}) {
  return (
    <div className="rounded-xl border border-dashed border-border p-4 text-sm">
      <div className="font-semibold">{title}</div>
      <div className="mt-1 text-muted-foreground">{why}</div>
      {next && (
        <div className="mt-2">
          <span className="font-semibold">Next step: </span>
          {next}
        </div>
      )}
      {owner && <div className="mt-1 text-[11px] text-muted-foreground">Owner: {owner}</div>}
    </div>
  );
}

export function ExtLink({
  href,
  children,
  className,
}: {
  href: string;
  children: ReactNode;
  className?: string;
}) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      className={cn(
        "inline-flex min-h-8 items-center gap-1 rounded-md px-1.5 text-xs font-semibold text-primary underline-offset-2 hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary",
        className,
      )}
    >
      {children}
      <span className="sr-only"> (opens in a new tab)</span>
    </a>
  );
}

export function KeyValues({ rows }: { rows: [string, ReactNode][] }) {
  return (
    <dl className="grid grid-cols-[minmax(0,auto)_minmax(0,1fr)] gap-x-4 gap-y-1 text-xs">
      {rows.map(([k, v]) => (
        <div key={k} className="contents">
          <dt className="text-muted-foreground">{k}</dt>
          <dd className="min-w-0 break-words font-medium">{v}</dd>
        </div>
      ))}
    </dl>
  );
}
