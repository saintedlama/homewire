import type { Period, ProfileDay } from "../types";

export const DAY_SHORT = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"] as const;
export const DAY_FULL = [
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
  "Sunday",
] as const;

export function timeToMinutes(t: string): number {
  const m = /^(\d{2}):(\d{2})$/.exec(t.trim());
  if (!m) return 0;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (h === 24 && min === 0) return 1440;
  return Math.max(0, Math.min(1440, h * 60 + min));
}

export function minutesToTime(minutes: number): string {
  const clamped = Math.max(0, Math.min(1440, Math.round(minutes)));
  if (clamped === 1440) return "24:00";
  const h = Math.floor(clamped / 60);
  const m = clamped % 60;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
}

export function snapMinutes(minutes: number, step = 15): number {
  return Math.max(0, Math.min(1440, Math.round(minutes / step) * step));
}

export function roundHalfDegree(v: number): number {
  return Math.round(v * 2) / 2;
}

export function clampTemp(v: number, min = 5.0, max = 30.0): number {
  return Math.max(min, Math.min(max, roundHalfDegree(v)));
}

export interface ThermalStyle {
  bg: string;
  border: string;
  text: string;
  pillBg: string;
}

export function getThermalStyle(temp: number): ThermalStyle {
  if (temp <= 16.5) {
    return {
      bg: "bg-sky-100",
      border: "border-sky-300",
      text: "text-sky-900",
      pillBg: "bg-sky-500",
    };
  }
  if (temp <= 19.5) {
    return {
      bg: "bg-teal-100",
      border: "border-teal-300",
      text: "text-teal-900",
      pillBg: "bg-teal-500",
    };
  }
  if (temp <= 21.5) {
    return {
      bg: "bg-amber-200/90",
      border: "border-amber-400",
      text: "text-amber-950",
      pillBg: "bg-amber-500",
    };
  }
  return {
    bg: "bg-orange-200/95",
    border: "border-orange-400",
    text: "text-orange-950",
    pillBg: "bg-orange-500",
  };
}

export function sortPeriods(periods: Period[]): Period[] {
  return [...periods].sort(
    (a, b) => timeToMinutes(a.starttime) - timeToMinutes(b.starttime)
  );
}

export function validateDay(day: ProfileDay): string | null {
  if (day.periods.length > 13) {
    return `${DAY_FULL[day.day_index]}: Max 13 periods per day allowed.`;
  }
  const sorted = sortPeriods(day.periods);
  for (let i = 0; i < sorted.length; i++) {
    const p = sorted[i];
    const start = timeToMinutes(p.starttime);
    const end = timeToMinutes(p.endtime);
    if (start >= end) {
      return `${DAY_FULL[day.day_index]}: Period ${p.starttime}–${p.endtime} has invalid range.`;
    }
    if (i < sorted.length - 1) {
      const nextStart = timeToMinutes(sorted[i + 1].starttime);
      if (end > nextStart) {
        return `${DAY_FULL[day.day_index]}: Period ${p.starttime}–${p.endtime} overlaps ${sorted[i + 1].starttime}–${sorted[i + 1].endtime}.`;
      }
    }
  }
  return null;
}

export function findSlotAtClick(
  periods: Period[],
  clickMinutes: number,
  defaultTemp: number
): Period | null {
  const sorted = sortPeriods(periods);
  const snappedCenter = snapMinutes(clickMinutes, 15);

  // Find surrounding bounds
  let minBound = 0;
  let maxBound = 1440;
  for (const p of sorted) {
    const s = timeToMinutes(p.starttime);
    const e = timeToMinutes(p.endtime);
    if (snappedCenter >= s && snappedCenter <= e) {
      return null;
    }
    if (e <= snappedCenter) {
      minBound = Math.max(minBound, e);
    }
    if (s >= snappedCenter) {
      maxBound = Math.min(maxBound, s);
      break;
    }
  }

  if (maxBound - minBound < 15) return null;

  let start = Math.max(minBound, snapMinutes(snappedCenter - 60, 15));
  let end = Math.min(maxBound, start + 120);
  if (end - start < 30) {
    start = minBound;
    end = Math.min(maxBound, start + 120);
  }
  if (end - start < 15) return null;

  return {
    starttime: minutesToTime(start),
    endtime: minutesToTime(end),
    value: defaultTemp,
  };
}

export function findFirstAvailableSlot(
  periods: Period[],
  defaultTemp: number
): Period | null {
  const sorted = sortPeriods(periods);
  const gaps: Array<[number, number]> = [];
  let cursor = 0;
  for (const p of sorted) {
    const s = timeToMinutes(p.starttime);
    const e = timeToMinutes(p.endtime);
    if (s - cursor >= 15) {
      gaps.push([cursor, s]);
    }
    cursor = Math.max(cursor, e);
  }
  if (1440 - cursor >= 15) {
    gaps.push([cursor, 1440]);
  }
  if (gaps.length === 0) return null;

  // Prefer morning (06:00+) or evening if available, else widest gap
  const preferred =
    gaps.find(([s, e]) => e >= 360 && Math.min(e, Math.max(s, 360)) + 60 <= e) ??
    gaps.sort((a, b) => b[1] - b[0] - (a[1] - a[0]))[0];

  const [gs, ge] = preferred;
  const start = gs < 360 && ge >= 420 ? 360 : gs;
  const end = Math.min(ge, start + 120);
  return {
    starttime: minutesToTime(start),
    endtime: minutesToTime(end),
    value: defaultTemp,
  };
}

export function totalHeatedMinutes(day: ProfileDay): number {
  return day.periods.reduce(
    (sum, p) => sum + Math.max(0, timeToMinutes(p.endtime) - timeToMinutes(p.starttime)),
    0
  );
}

export function formatDurationHours(minutes: number): string {
  const hours = minutes / 60;
  return Number.isInteger(hours) ? `${hours}h` : `${hours.toFixed(1)}h`;
}

export function cloneDays(days: ProfileDay[]): ProfileDay[] {
  return days.map((d) => ({
    ...d,
    periods: d.periods.map((p) => ({ ...p })),
  }));
}

export function isDraftDirty(
  savedName: string,
  draftName: string,
  savedDays: ProfileDay[],
  draftDays: ProfileDay[]
): boolean {
  if (savedName.trim() !== draftName.trim()) return true;
  if (savedDays.length !== draftDays.length) return true;
  for (let i = 0; i < savedDays.length; i++) {
    const a = savedDays[i];
    const b = draftDays[i];
    if (a.base_value !== b.base_value) return true;
    if (a.periods.length !== b.periods.length) return true;
    for (let j = 0; j < a.periods.length; j++) {
      if (
        a.periods[j].starttime !== b.periods[j].starttime ||
        a.periods[j].endtime !== b.periods[j].endtime ||
        a.periods[j].value !== b.periods[j].value
      ) {
        return true;
      }
    }
  }
  return false;
}
