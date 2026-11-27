import * as React from "react";
import {
  Body, Button, Column, Container, Head, Hr, Html, Link, Preview, Row, Section, Text,
} from "@react-email/components";

import type { TemplateEntry } from "./registry";
import {
  BRIEFING_APP_URL, capacityLine, formatMinutes, type BriefTask, type MorningBriefing,
} from "@/lib/morningBriefing/model";

const INK = "#0b1220";
const INK_2 = "#16213a";
const BODY = "#334155";
const MUTED = "#64748b";
const LINE = "#e8edf3";
const SOFT = "#f6f8fb";
const EMERALD = "#0f9d76";
const EMERALD_SOFT = "#e7f7f1";
const RED = "#c2410c";
const RED_SOFT = "#fff1ea";
const AMBER = "#a16207";
const AMBER_SOFT = "#fef7e0";
const BLUE = "#1d5fd1";
const BLUE_SOFT = "#eaf1fe";

const PRIORITY_DOT: Record<string, string> = { critical: "#e0342a", high: "#f07c1a", medium: "#2e90fa", low: "#12b886" };
const link = (section: string) => `${BRIEFING_APP_URL}/?section=${encodeURIComponent(section)}`;

const SectionTitle = ({ icon, title, action, href }: { icon: string; title: string; action?: string; href?: string }) => (
  <Row style={{ marginBottom: "10px" }}>
    <Column>
      <Text style={sectionTitle}><span style={{ marginRight: "8px" }}>{icon}</span>{title}</Text>
    </Column>
    {action && href ? (
      <Column align="right" style={{ width: "140px" }}>
        <Link href={href} style={sectionLink}>{action} →</Link>
      </Column>
    ) : null}
  </Row>
);

const Card = ({ children, tint }: { children: React.ReactNode; tint?: string }) => (
  <Section style={{ ...card, backgroundColor: tint || "#ffffff" }}>{children}</Section>
);

const Chip = ({ label, fg, bg }: { label: string; fg: string; bg: string }) => (
  <span style={{ display: "inline-block", padding: "2px 8px", borderRadius: "999px", fontSize: "11px", fontWeight: 700, color: fg, backgroundColor: bg, marginLeft: "6px", whiteSpace: "nowrap" }}>{label}</span>
);

const TaskRow = ({ t, last }: { t: BriefTask; last?: boolean }) => {
  const late = (t.daysLate || 0) > 0;
  return (
    <table width="100%" cellPadding={0} cellSpacing={0} role="presentation" style={{ borderBottom: last ? "none" : `1px solid ${LINE}` }}>
      <tbody>
        <tr>
          <td style={{ width: "14px", verticalAlign: "top", paddingTop: "15px" }}>
            <div style={{ width: "8px", height: "8px", borderRadius: "999px", backgroundColor: PRIORITY_DOT[t.priority] || PRIORITY_DOT.medium }} />
          </td>
          <td style={{ padding: "10px 0" }}>
            <Text style={taskTitle}>{t.title}</Text>
            <Text style={taskMeta}>
              {[t.time, t.estimateMin ? formatMinutes(t.estimateMin) : "", t.area].filter(Boolean).join(" · ") || "\u00a0"}
            </Text>
          </td>
          <td align="right" style={{ verticalAlign: "top", paddingTop: "10px", width: "120px" }}>
            {t.dueLabel ? <Chip label={t.dueLabel} fg={late ? RED : t.dueLabel === "today" ? EMERALD : MUTED} bg={late ? RED_SOFT : t.dueLabel === "today" ? EMERALD_SOFT : SOFT} /> : null}
          </td>
        </tr>
      </tbody>
    </table>
  );
};

const TaskList = ({ tasks, more, moreHref }: { tasks: BriefTask[]; more?: number; moreHref?: string }) => (
  <>
    {tasks.map((t, i) => <TaskRow key={`${t.title}-${i}`} t={t} last={i === tasks.length - 1 && !more} />)}
    {more ? <Text style={moreText}><Link href={moreHref || link("tasks")} style={sectionLink}>+ {more} more in Mission Control →</Link></Text> : null}
  </>
);

const Stat = ({ value, label, tone }: { value: string | number; label: string; tone?: string }) => (
  <td align="center" style={statCell}>
    <div style={{ fontSize: "26px", lineHeight: "30px", fontWeight: 800, color: tone || "#ffffff", letterSpacing: "-0.5px" }}>{value}</div>
    <div style={{ fontSize: "11px", lineHeight: "16px", color: "#9fb0c8", textTransform: "uppercase", letterSpacing: "0.8px", fontWeight: 600 }}>{label}</div>
  </td>
);

const SHAPE_COLOR = { busy: "#3b82f6", free: "#1f2b45", focus: "#10b981", past: "#141c2e" } as const;

const DayShape = ({ b }: { b: MorningBriefing }) => !b.calendarConnected ? (
  <Section style={{ marginTop: "18px" }}>
    <Text style={{ ...eyebrow, color: "#9fb0c8", letterSpacing: "1.2px" }}>YOUR DAY AT A GLANCE</Text>
    <Text style={{ margin: "6px 0 0", fontSize: "12px", lineHeight: "18px", color: "#9fb0c8" }}>Calendar not available, so free time is unknown.</Text>
  </Section>
) : (
  <Section style={{ marginTop: "18px" }}>
    <Text style={{ ...eyebrow, color: "#9fb0c8", letterSpacing: "1.2px" }}>YOUR DAY AT A GLANCE · 08:00–20:00</Text>
    <table width="100%" cellPadding={0} cellSpacing={0} role="presentation" style={{ marginTop: "8px", tableLayout: "fixed" }}>
      <tbody>
        <tr>
          {b.dayShape.map((cell, i) => (
            <td key={i} style={{ padding: "0 1px" }}>
              <div style={{ height: "18px", borderRadius: i === 0 ? "6px 2px 2px 6px" : i === b.dayShape.length - 1 ? "2px 6px 6px 2px" : "2px", backgroundColor: SHAPE_COLOR[cell] }} />
            </td>
          ))}
        </tr>
        <tr>
          {b.dayShape.map((_, i) => (
            <td key={`l${i}`} style={{ fontSize: "10px", lineHeight: "16px", color: "#6b7a93", paddingTop: "4px" }}>{i % 8 === 0 ? `${String(8 + i / 2).padStart(2, "0")}` : ""}</td>
          ))}
        </tr>
      </tbody>
    </table>
    <Text style={{ margin: "6px 0 0", fontSize: "12px", lineHeight: "18px", color: "#9fb0c8" }}>
      <span style={{ color: "#60a5fa" }}>■</span> booked {formatMinutes(b.capacity.bookedMinutes) || "0m"}
      {"  ·  "}<span style={{ color: "#34d399" }}>■</span> best focus{b.focusWindow ? ` ${b.focusWindow.start}–${b.focusWindow.end}` : " —"}
      {"  ·  "}free {formatMinutes(b.capacity.freeMinutes) || "0m"}
    </Text>
  </Section>
);

const CAPACITY_TONE = {
  over: { fg: "#c2410c", bg: "#fff1ea", icon: "🚦", title: "Today doesn't fit" },
  tight: { fg: "#a16207", bg: "#fef7e0", icon: "⚖️", title: "Tight day" },
  fits: { fg: "#0f9d76", bg: "#e7f7f1", icon: "✨", title: "Today fits" },
  unknown: { fg: "#334155", bg: "#f6f8fb", icon: "⏳", title: "Your time today" },
} as const;

export const MorningBriefingEmail = ({ briefing: b }: { briefing: MorningBriefing }) => {
  const agendaEmpty = !b.agenda.length && !b.allDayEvents.length;
  const trend = b.momentum.doneWeek - b.momentum.donePrevWeek;
  return (
    <Html lang="en" dir="ltr">
      <Head>
        <meta name="color-scheme" content="light only" />
        <meta name="supported-color-schemes" content="light" />
      </Head>
      <Preview>{b.headline}</Preview>
      <Body style={main}>
        <Container style={container}>
          {/* ─── Data warning: first, so a missing or old copy never reads as a clear day ─── */}
          {b.dataNotice ? (
            <Section style={{ ...card, backgroundColor: b.dataNotice.tone === "red" ? RED_SOFT : AMBER_SOFT, borderColor: b.dataNotice.tone === "red" ? RED : AMBER }}>
              <Text style={{ ...sectionTitle, color: b.dataNotice.tone === "red" ? RED : AMBER }}><span style={{ marginRight: "8px" }}>⚠️</span>{b.dataNotice.title}</Text>
              <Text style={{ ...emptyText, marginTop: "6px" }}>{b.dataNotice.text}</Text>
              <Text style={{ ...emptyText, marginTop: "8px" }}><Link href={link("now")} style={sectionLink}>Open Mission Control →</Link></Text>
            </Section>
          ) : null}

          {/* ─── Hero ─── */}
          <Section style={hero}>
            <Text style={eyebrow}>MISSION CONTROL · MORNING BRIEFING</Text>
            <Text style={heroTitle}>{b.greeting}.</Text>
            <Text style={heroDate}>{b.dateLabel}</Text>
            <Text style={heroHeadline}>{b.headline}</Text>
            <table width="100%" cellPadding={0} cellSpacing={0} role="presentation" style={{ marginTop: "18px", borderTop: `1px solid ${INK_2}` }}>
              <tbody>
                <tr>
                  <Stat value={b.stats.meetings} label="Calendar" />
                  <Stat value={b.stats.dueToday} label="Due today" tone={b.stats.dueToday ? "#5eead4" : undefined} />
                  <Stat value={b.stats.overdue} label="Overdue" tone={b.stats.overdue ? "#fdba74" : undefined} />
                  <Stat value={formatMinutes(b.stats.focusMinutes) || "—"} label="Work load" />
                </tr>
              </tbody>
            </table>
            <DayShape b={b} />
            <div style={{ height: "18px" }} />
          </Section>

          {/* ─── Start here ─── */}
          {b.startHere.length ? (
            <Card tint={EMERALD_SOFT}>
              <SectionTitle icon="🎯" title="Start here" action="Open Today" href={link("now")} />
              {b.startHere.map((t, i) => (
                <table key={`${t.title}-${i}`} width="100%" cellPadding={0} cellSpacing={0} role="presentation" style={{ marginBottom: i === b.startHere.length - 1 ? 0 : "8px" }}>
                  <tbody>
                    <tr>
                      <td style={{ width: "36px", verticalAlign: "top" }}>
                        <div style={rankBadge}>{i + 1}</div>
                      </td>
                      <td style={{ verticalAlign: "top" }}>
                        <Text style={{ ...taskTitle, fontSize: "16px" }}>{t.title}</Text>
                        <Text style={{ ...taskMeta, color: EMERALD }}>
                          {[t.reason, t.estimateMin ? `~${formatMinutes(t.estimateMin)}` : "", t.priority === "critical" || t.priority === "high" ? `${t.priority} priority` : ""].filter(Boolean).join(" · ")}
                        </Text>
                      </td>
                    </tr>
                  </tbody>
                </table>
              ))}
            </Card>
          ) : null}

          {/* ─── Capacity ─── */}
          {(() => {
            const tone = CAPACITY_TONE[b.capacity.verdict];
            return (
              <Section style={{ ...card, backgroundColor: tone.bg, borderColor: tone.bg }}>
                <Text style={{ ...sectionTitle, color: tone.fg }}><span style={{ marginRight: "8px" }}>{tone.icon}</span>{tone.title}</Text>
                <Text style={{ ...emptyText, marginTop: "6px" }}>{capacityLine(b)}</Text>
                {b.deferSuggestions.length ? (
                  <Text style={{ ...taskMeta, marginTop: "8px", color: BODY }}>
                    Easiest to move: {b.deferSuggestions.map((t, i) => <span key={i}><strong style={{ color: INK }}>{t}</strong>{i < b.deferSuggestions.length - 1 ? " · " : ""}</span>)}
                  </Text>
                ) : null}
              </Section>
            );
          })()}

          {/* ─── Schedule ─── */}
          <Card>
            <SectionTitle icon="🗓️" title="Today's schedule" action="Calendar" href={link("calendar")} />
            {b.allDayEvents.map((e, i) => (
              <Text key={`ad-${i}`} style={allDay}>All day · {e}</Text>
            ))}
            {b.agenda.map((a, i) => (
              <table key={`ag-${i}`} width="100%" cellPadding={0} cellSpacing={0} role="presentation" style={{ borderBottom: i === b.agenda.length - 1 ? "none" : `1px solid ${LINE}` }}>
                <tbody>
                  <tr>
                    <td style={{ width: "92px", padding: "9px 0", verticalAlign: "top" }}>
                      <Text style={timeText}>{a.start}{a.end ? <span style={{ color: MUTED, fontWeight: 500 }}>–{a.end}</span> : null}</Text>
                    </td>
                    <td style={{ padding: "9px 0", borderLeft: `3px solid ${a.kind === "event" ? BLUE : a.kind === "reminder" ? AMBER : EMERALD}`, paddingLeft: "12px" }}>
                      <Text style={taskTitle}>{a.title}</Text>
                      {a.detail ? <Text style={taskMeta}>{a.detail}</Text> : null}
                    </td>
                  </tr>
                </tbody>
              </table>
            ))}
            {agendaEmpty ? (
              <Text style={emptyText}>{b.calendarConnected ? "No meetings or time blocks today — the whole day is yours." : b.calendarNote || "Calendar wasn't readable this morning; tasks and reminders are still listed below."}</Text>
            ) : null}
            {!agendaEmpty && b.calendarNote ? <Text style={{ ...taskMeta, marginTop: "8px" }}>{b.calendarNote}</Text> : null}
            {b.focusWindow ? (
              <Section style={focusBox}>
                <Text style={{ ...taskTitle, color: INK }}>⚡ Best focus window: {b.focusWindow.start}–{b.focusWindow.end}</Text>
                <Text style={taskMeta}>{formatMinutes(b.focusWindow.minutes)} with nothing booked{b.startHere[0] ? ` — a good slot for “${b.startHere[0].title}”` : ""}.</Text>
              </Section>
            ) : null}
          </Card>

          {/* ─── Overdue ─── */}
          {b.overdue.length ? (
            <Card tint={RED_SOFT}>
              <SectionTitle icon="⏰" title={`Overdue · ${b.overdue.length + b.overdueMore}`} action="Review" href={link("review")} />
              <Text style={hint}>Do it, give it a new date, or drop it — each one you clear is one less thing on your mind.</Text>
              <TaskList tasks={b.overdue} more={b.overdueMore} moreHref={link("review")} />
            </Card>
          ) : null}

          {/* ─── Today ─── */}
          {b.dueToday.length || b.plannedToday.length ? (
            <Card>
              {b.dueToday.length ? (
                <>
                  <SectionTitle icon="✅" title={`Due today · ${b.dueToday.length}`} action="Tasks" href={link("tasks")} />
                  <TaskList tasks={b.dueToday} />
                </>
              ) : null}
              {b.plannedToday.length ? (
                <>
                  <div style={{ height: b.dueToday.length ? "14px" : 0 }} />
                  <SectionTitle icon="📌" title="Planned for today" />
                  <TaskList tasks={b.plannedToday} />
                </>
              ) : null}
            </Card>
          ) : null}

          {/* ─── Quick wins ─── */}
          {b.quickWins.length ? (
            <Card>
              <SectionTitle icon="⚡" title="Quick wins · 15 min or less" action="Tasks" href={link("tasks")} />
              <Text style={hint}>Perfect for the gaps between meetings — each one done is one less open loop.</Text>
              <TaskList tasks={b.quickWins} />
            </Card>
          ) : null}

          {/* ─── Money ─── */}
          {b.bills.length ? (
            <Card>
              <SectionTitle icon="💶" title="Money this week" action="Finance" href={link("payments")} />
              {b.bills.map((x, i) => (
                <table key={`b-${i}`} width="100%" cellPadding={0} cellSpacing={0} role="presentation" style={{ borderBottom: i === b.bills.length - 1 ? "none" : `1px solid ${LINE}` }}>
                  <tbody>
                    <tr>
                      <td style={{ padding: "9px 0" }}>
                        <Text style={taskTitle}>{x.direction === "collect" ? "↘ " : ""}{x.title}</Text>
                        <Text style={taskMeta}>{x.direction === "collect" ? "to collect" : "to pay"}</Text>
                      </td>
                      <td align="right" style={{ padding: "9px 0", width: "150px" }}>
                        <Text style={{ ...taskTitle, textAlign: "right" }}>{x.amount || "—"}</Text>
                        <Text style={{ ...taskMeta, textAlign: "right", color: x.late ? RED : MUTED, fontWeight: x.late ? 700 : 500 }}>{x.dueLabel}</Text>
                      </td>
                    </tr>
                  </tbody>
                </table>
              ))}
              {b.billTotals.length ? <Text style={totalText}>To pay in the next 7 days: <strong>{b.billTotals.join(" + ")}</strong></Text> : null}
            </Card>
          ) : null}

          {/* ─── Reminders + Habits ─── */}
          {b.reminders.length || b.habits.length ? (
            <Card>
              {b.reminders.length ? (
                <>
                  <SectionTitle icon="🔔" title="Reminders" action="Reminders" href={link("reminders")} />
                  {b.reminders.map((r, i) => (
                    <Text key={`r-${i}`} style={lineItem}>
                      <span style={{ ...timeText, display: "inline-block", width: "84px", color: r.late ? RED : INK }}>{r.time}</span>{r.title}{r.late ? <Chip label="missed" fg={RED} bg={RED_SOFT} /> : null}
                    </Text>
                  ))}
                </>
              ) : null}
              {b.habits.length ? (
                <>
                  <div style={{ height: b.reminders.length ? "14px" : 0 }} />
                  <SectionTitle icon="🔥" title="Habits today" action="Habits" href={link("habits")} />
                  {b.habits.map((h, i) => (
                    <Text key={`h-${i}`} style={lineItem}>
                      <span style={{ display: "inline-block", width: "26px" }}>{h.icon || "•"}</span>{h.name}
                      {h.streak ? <Chip label={`${h.streak}-day streak`} fg={EMERALD} bg={EMERALD_SOFT} /> : null}
                      {h.atRisk ? <Chip label="restart today" fg={AMBER} bg={AMBER_SOFT} /> : null}
                    </Text>
                  ))}
                </>
              ) : null}
            </Card>
          ) : null}

          {/* ─── Coming up ─── */}
          {b.tomorrow.length || b.week.length || b.tomorrowEvents.length ? (
            <Card>
              <SectionTitle icon="🔭" title="Coming up" action="Plan the week" href={link("tasks")} />
              {b.tomorrow.length || b.tomorrowEvents.length ? <Text style={subLabel}>Tomorrow</Text> : null}
              {b.tomorrowEvents.map((e, i) => (
                <Text key={`te-${i}`} style={{ ...lineItem, margin: "6px 0", color: BLUE, fontWeight: 600 }}>🗓️ {e}</Text>
              ))}
              <TaskList tasks={b.tomorrow} />
              {b.week.length ? <Text style={{ ...subLabel, marginTop: b.tomorrow.length ? "12px" : 0 }}>Next 7 days</Text> : null}
              <TaskList tasks={b.week} more={b.weekMore} />
            </Card>
          ) : null}

          {/* ─── Decide & watch ─── */}
          {b.inboxCount || b.decisions.length || b.watch.length ? (
            <Card>
              <SectionTitle icon="🧭" title="Needs your attention" action="Findings" href={link("decisions")} />
              {b.inboxCount ? (
                <Section style={{ ...noticeBox, backgroundColor: BLUE_SOFT }}>
                  <Text style={{ ...taskTitle, color: BLUE }}>📥 {b.inboxCount} capture{b.inboxCount === 1 ? "" : "s"} waiting in your Inbox</Text>
                  <Text style={taskMeta}>{b.inboxSample.join(" · ")}{b.inboxCount > b.inboxSample.length ? " …" : ""} — two minutes to give each a date or drop it.</Text>
                </Section>
              ) : null}
              {b.decisions.map((d, i) => (
                <Section key={`d-${i}`} style={{ ...noticeBox, backgroundColor: d.severity === "critical" || d.severity === "high" ? RED_SOFT : SOFT }}>
                  <Text style={taskTitle}><Link href={link("decisions")} style={{ color: INK, textDecoration: "none" }}>Decide: {d.title} →</Link></Text>
                  {d.recommendation ? <Text style={taskMeta}>Suggested: {d.recommendation}</Text> : null}
                </Section>
              ))}
              {b.watch.map((w, i) => {
                const color = w.tone === "red" ? RED : w.tone === "amber" ? AMBER : BLUE;
                return (
                  <Section key={`w-${i}`} style={{ ...noticeBox, backgroundColor: w.tone === "red" ? RED_SOFT : w.tone === "amber" ? AMBER_SOFT : BLUE_SOFT }}>
                    <Text style={{ ...taskTitle, color }}>
                      {w.section ? <Link href={link(w.section)} style={{ color, textDecoration: "none" }}>{w.label} →</Link> : w.label}
                    </Text>
                    {w.detail ? <Text style={taskMeta}>{w.detail}</Text> : null}
                  </Section>
                );
              })}
            </Card>
          ) : null}

          {/* ─── News ─── */}
          {b.news.length ? (
            <Card>
              <SectionTitle icon="📰" title="Worth reading" action="Industry news" href={link("industry")} />
              {b.news.map((n, i) => (
                <Text key={`n-${i}`} style={lineItem}>
                  <Link href={n.url} style={{ color: INK, fontWeight: 600, textDecoration: "none" }}>{n.title}</Link>
                  <span style={{ color: MUTED }}> · {n.source}</span>
                </Text>
              ))}
            </Card>
          ) : null}

          {/* ─── Momentum ─── */}
          <Card tint={SOFT}>
            <SectionTitle icon="📈" title="Momentum" />
            <table width="100%" cellPadding={0} cellSpacing={0} role="presentation">
              <tbody>
                <tr>
                  <td align="center" style={momentumCell}><div style={momentumValue}>{b.momentum.doneYesterday}</div><div style={momentumLabel}>done yesterday</div></td>
                  <td align="center" style={momentumCell}><div style={momentumValue}>{b.momentum.doneWeek}</div><div style={momentumLabel}>last 7 days</div></td>
                  <td align="center" style={momentumCell}><div style={{ ...momentumValue, color: trend > 0 ? EMERALD : trend < 0 ? AMBER : INK }}>{trend > 0 ? `+${trend}` : trend}</div><div style={momentumLabel}>vs week before</div></td>
                  <td align="center" style={momentumCell}><div style={momentumValue}>{b.stats.openTotal}</div><div style={momentumLabel}>open in total</div></td>
                </tr>
              </tbody>
            </table>
            {b.momentum.yesterdayTitles.length ? (
              <Text style={{ ...taskMeta, marginTop: "12px" }}>Yesterday you closed: {b.momentum.yesterdayTitles.join(" · ")}. Nice work.</Text>
            ) : null}
          </Card>

          <Section style={{ textAlign: "center", padding: "8px 0 4px" }}>
            <Button href={link("now")} style={cta}>Open my day in Mission Control</Button>
          </Section>
          <Hr style={{ borderColor: LINE, margin: "22px 0 12px" }} />
          <Text style={footer}>
            Sent every morning at your chosen time from your own Gmail account. Times shown in {b.timeZone}.<br />
            {b.dataAsOfLabel ? <>Built from your Mission Control data as of {b.dataAsOfLabel}.<br /></> : null}
            Change the time or turn it off in Mission Control → Settings → Daily email.
          </Text>
        </Container>
      </Body>
    </Html>
  );
};

export const template = {
  component: MorningBriefingEmail,
  subject: "Your morning briefing",
  displayName: "Morning briefing",
} satisfies TemplateEntry;

const font = "-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif";
const main = { backgroundColor: "#ffffff", fontFamily: font, margin: 0, padding: "0" };
const container = { maxWidth: "640px", margin: "0 auto", padding: "20px 14px 32px" };
const hero = { backgroundColor: INK, borderRadius: "22px", padding: "28px 26px 8px", marginBottom: "14px" };
const eyebrow = { margin: 0, color: "#5eead4", fontSize: "11px", letterSpacing: "1.6px", fontWeight: 700 };
const heroTitle = { margin: "14px 0 0", color: "#ffffff", fontSize: "30px", lineHeight: "36px", fontWeight: 800, letterSpacing: "-0.6px" };
const heroDate = { margin: "2px 0 0", color: "#9fb0c8", fontSize: "15px", lineHeight: "22px" };
const heroHeadline = { margin: "16px 0 0", color: "#e2e8f0", fontSize: "16px", lineHeight: "25px" };
const statCell = { padding: "16px 4px 14px", width: "25%" };
const card = { border: `1px solid ${LINE}`, borderRadius: "18px", padding: "18px 20px", marginBottom: "14px" };
const sectionTitle = { margin: 0, color: INK, fontSize: "15px", lineHeight: "22px", fontWeight: 800, letterSpacing: "-0.2px" };
const sectionLink = { color: EMERALD, fontSize: "13px", fontWeight: 700, textDecoration: "none" };
const taskTitle = { margin: 0, color: INK, fontSize: "14px", lineHeight: "20px", fontWeight: 600 };
const taskMeta = { margin: "2px 0 0", color: MUTED, fontSize: "12px", lineHeight: "18px" };
const moreText = { margin: "10px 0 0", fontSize: "13px" };
const hint = { margin: "-4px 0 6px", color: BODY, fontSize: "13px", lineHeight: "19px" };
const emptyText = { margin: "4px 0 0", color: BODY, fontSize: "14px", lineHeight: "21px" };
const allDay = { margin: "0 0 8px", padding: "7px 12px", borderRadius: "10px", backgroundColor: BLUE_SOFT, color: BLUE, fontSize: "13px", fontWeight: 600 };
const timeText = { margin: 0, color: INK, fontSize: "13px", lineHeight: "20px", fontWeight: 700, fontVariantNumeric: "tabular-nums" as const };
const focusBox = { marginTop: "12px", padding: "12px 14px", borderRadius: "12px", backgroundColor: EMERALD_SOFT };
const rankBadge = { width: "26px", height: "26px", borderRadius: "999px", backgroundColor: EMERALD, color: "#ffffff", fontSize: "13px", fontWeight: 800, lineHeight: "26px", textAlign: "center" as const };
const totalText = { margin: "12px 0 0", color: BODY, fontSize: "13px" };
const lineItem = { margin: "0 0 8px", color: INK, fontSize: "14px", lineHeight: "21px" };
const subLabel = { margin: "0 0 2px", color: MUTED, fontSize: "11px", fontWeight: 700, letterSpacing: "0.8px", textTransform: "uppercase" as const };
const noticeBox = { padding: "11px 14px", borderRadius: "12px", marginBottom: "8px" };
const momentumCell = { padding: "6px 2px", width: "25%" };
const momentumValue = { fontSize: "22px", lineHeight: "26px", fontWeight: 800, color: INK };
const momentumLabel = { fontSize: "11px", lineHeight: "15px", color: MUTED };
const cta = { backgroundColor: EMERALD, color: "#ffffff", borderRadius: "999px", padding: "14px 26px", fontSize: "15px", fontWeight: 700, textDecoration: "none" };
const footer = { margin: 0, color: MUTED, fontSize: "12px", lineHeight: "18px", textAlign: "center" as const };
