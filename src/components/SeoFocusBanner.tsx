import { ArrowDown, Globe2 } from "lucide-react";

/**
 * Shown at the top of SEO when another section (a Home card) opened it for one
 * website. The Search performance dashboard first on the page covers every
 * site, so this says which site is in focus and jumps to its section.
 */
export default function SeoFocusBanner({
  siteName,
  onJump,
  onShowAll,
}: {
  siteName: string;
  onJump: () => void;
  onShowAll: () => void;
}) {
  return (
    <div
      role="status"
      className="flex flex-col gap-3 rounded-2xl border border-primary/30 bg-primary/5 p-3 shadow-sm sm:flex-row sm:items-center"
    >
      <div className="flex min-w-0 flex-1 items-start gap-2">
        <Globe2 size={16} className="mt-0.5 shrink-0 text-primary" aria-hidden="true" />
        <p className="min-w-0 text-sm leading-relaxed">
          <strong className="font-semibold text-foreground">Showing {siteName}</strong>
          <span className="text-muted-foreground">
            {" "}
            · The search dashboard first on this page covers every site; {siteName}&apos;s SEO
            details start further down.
          </span>
        </p>
      </div>
      <div className="flex shrink-0 flex-wrap gap-2">
        <button type="button" onClick={onJump} className="btn-primary text-xs">
          <ArrowDown size={14} aria-hidden="true" /> Go to {siteName}
        </button>
        <button type="button" onClick={onShowAll} className="btn-secondary text-xs">
          Show all websites
        </button>
      </div>
    </div>
  );
}
