import { CalendarDays } from "lucide-react";
import { useFamilySchedule } from "@/hooks/useFamilySchedule";
import { dateKey, scheduleOccurs, timeMinutes } from "@/lib/familySchedule";
import { useMinuteClock } from "@/hooks/useMinuteClock";
import { useNavigationStore } from "@/stores/navigationStore";
export default function FamilyScheduleToday() {
  const { rows } = useFamilySchedule(), clock = useMinuteClock();
  const now = (zone: string) => new Intl.DateTimeFormat("en-GB", { timeZone: zone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date());
  const upcoming = rows.filter(row => !row.archived && scheduleOccurs(row.rule, dateKey(new Date(), row.rule.timezone)) && row.rule.endTime >= now(row.rule.timezone)).sort((a, b) => timeMinutes(a.rule.startTime) - timeMinutes(now(a.rule.timezone)) - timeMinutes(b.rule.startTime) + timeMinutes(now(b.rule.timezone))).slice(0, 3);
  if (!rows.length) return null;
  const deviceZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const open = () => useNavigationStore.getState().setActiveSection("family-schedule");
  return <section className="rounded-2xl border border-primary/20 bg-card p-4" aria-label="Family timetable today" data-minute={clock.nowHHMM}>
    <div className="flex items-center justify-between gap-3">
      <div className="flex min-w-0 items-center gap-2.5"><span className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-primary/10 text-primary"><CalendarDays size={18} /></span><strong className="truncate text-[15px]">Family today</strong></div>
      <button type="button" className="min-h-10 shrink-0 rounded-xl px-3 text-sm font-semibold text-primary hover:bg-primary/10" onClick={open}>Open timetable</button>
    </div>
    {upcoming.length ? <ul className="mt-3 grid gap-2 sm:grid-cols-2 lg:grid-cols-3">{upcoming.map(row => <li key={row.id} className="flex min-w-0 items-center gap-3 rounded-xl bg-secondary/70 px-3 py-2.5">
      <span className="shrink-0 rounded-lg bg-background/70 px-2 py-1 text-sm font-bold tabular-nums">{row.rule.startTime}</span>
      <span className="min-w-0 text-sm leading-snug"><strong className="font-semibold">{row.rule.member}</strong><span className="text-muted-foreground"> · </span>{row.rule.title}{row.rule.conditional ? <span className="text-muted-foreground"> (confirm)</span> : null}{row.rule.timezone !== deviceZone && <small className="block text-xs text-muted-foreground">{row.rule.timezone}</small>}</span>
    </li>)}</ul> : <p className="mt-3 text-sm text-muted-foreground">No remaining activities today.</p>}
  </section>;
}
