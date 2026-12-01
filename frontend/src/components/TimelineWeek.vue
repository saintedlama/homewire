<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from "vue";
import {
  AlertCircle,
  ChevronDown,
  ChevronRight,
  Clock,
  Copy,
  Minus,
  Plus,
  Trash2,
} from "lucide-vue-next";
import type { ProfileDay } from "../types";
import {
  clampTemp,
  DAY_FULL,
  DAY_SHORT,
  findFirstAvailableSlot,
  formatDurationHours,
  getThermalStyle,
  minutesToTime,
  sortPeriods,
  timeToMinutes,
  totalHeatedMinutes,
  validateDay,
} from "../utils/schedule";

const props = defineProps<{
  days: ProfileDay[];
  minTemp: number;
  maxTemp: number;
}>();

const emit = defineEmits<{
  changeDays: [nextDays: ProfileDay[]];
}>();

const HOUR_MARKS = [0, 3, 6, 9, 12, 15, 18, 21, 24];

const selectedDay = ref<number | null>(0);
const selectedPeriodIdx = ref<number | null>(null);
const copyMenuDay = ref<number | null>(null);

function handleWindowClick() {
  if (copyMenuDay.value !== null) {
    copyMenuDay.value = null;
  }
}

onMounted(() => {
  window.addEventListener("click", handleWindowClick);
});

onUnmounted(() => {
  window.removeEventListener("click", handleWindowClick);
});

const dayErrors = computed(() => props.days.map((d) => validateDay(d)));

const quickTempChips = computed(() =>
  [17.0, 19.5, 21.0, 22.5].filter(
    (t) => t >= props.minTemp && t <= props.maxTemp
  )
);

function buildTimeOptions(extraValue?: string): string[] {
  const opts: string[] = [];
  for (let m = 0; m <= 1440; m += 15) {
    opts.push(minutesToTime(m));
  }
  if (extraValue && !opts.includes(extraValue)) {
    opts.push(extraValue);
    opts.sort((a, b) => timeToMinutes(a) - timeToMinutes(b));
  }
  return opts;
}

function updateDay(dayIdx: number, updater: (d: ProfileDay) => ProfileDay) {
  emit(
    "changeDays",
    props.days.map((d, i) => (i === dayIdx ? updater(d) : d))
  );
}

function selectDay(dayIdx: number, periodIdx: number | null = null) {
  selectedDay.value = dayIdx;
  selectedPeriodIdx.value = periodIdx;
}

function toggleDayRow(dayIdx: number) {
  if (selectedDay.value === dayIdx) {
    selectedDay.value = null;
    selectedPeriodIdx.value = null;
  } else {
    selectedDay.value = dayIdx;
    selectedPeriodIdx.value = null;
  }
}

function addPeriodToDay(dayIdx: number) {
  const day = props.days[dayIdx];
  if (!day || day.periods.length >= 13) return;
  const defaultTemp = clampTemp(
    Math.max(day.base_value + 3.5, 21.0),
    props.minTemp,
    props.maxTemp
  );
  const slot = findFirstAvailableSlot(day.periods, defaultTemp);
  if (!slot) return;

  const nextPeriods = sortPeriods([...day.periods, slot]);
  const newIdx = nextPeriods.findIndex(
    (p) => p.starttime === slot.starttime && p.endtime === slot.endtime
  );
  updateDay(dayIdx, (d) => ({ ...d, periods: nextPeriods }));
  selectedDay.value = dayIdx;
  selectedPeriodIdx.value = newIdx >= 0 ? newIdx : null;
}

function updatePeriodStart(dayIdx: number, pIdx: number, newStart: string) {
  const day = props.days[dayIdx];
  const target = day?.periods[pIdx];
  if (!target) return;

  const newStartMin = timeToMinutes(newStart);
  const oldStartMin = timeToMinutes(target.starttime);
  const oldEndMin = timeToMinutes(target.endtime);
  const oldDuration = Math.max(15, oldEndMin - oldStartMin);

  // If moving start past or equal to current end, shift end forward cleanly preserving duration
  const nextEnd =
    newStartMin >= oldEndMin
      ? minutesToTime(Math.min(1440, newStartMin + oldDuration))
      : target.endtime;

  const updatedItem = { ...target, starttime: newStart, endtime: nextEnd };
  const nextPeriods = sortPeriods(
    day.periods.map((item, idx) => (idx === pIdx ? updatedItem : item))
  );
  const nextIdx = nextPeriods.indexOf(updatedItem);

  updateDay(dayIdx, (d) => ({ ...d, periods: nextPeriods }));
  selectedPeriodIdx.value = nextIdx >= 0 ? nextIdx : null;
}

function updatePeriodEnd(dayIdx: number, pIdx: number, newEnd: string) {
  const day = props.days[dayIdx];
  const target = day?.periods[pIdx];
  if (!target) return;

  const newEndMin = timeToMinutes(newEnd);
  const oldStartMin = timeToMinutes(target.starttime);

  // If moving end before or equal to current start, pull start back cleanly
  const nextStart =
    newEndMin <= oldStartMin
      ? minutesToTime(Math.max(0, newEndMin - 60))
      : target.starttime;

  const updatedItem = { ...target, starttime: nextStart, endtime: newEnd };
  const nextPeriods = sortPeriods(
    day.periods.map((item, idx) => (idx === pIdx ? updatedItem : item))
  );
  const nextIdx = nextPeriods.indexOf(updatedItem);

  updateDay(dayIdx, (d) => ({ ...d, periods: nextPeriods }));
  selectedPeriodIdx.value = nextIdx >= 0 ? nextIdx : null;
}

function removePeriod(dayIdx: number, pIdx: number) {
  updateDay(dayIdx, (d) => ({
    ...d,
    periods: d.periods.filter((_, idx) => idx !== pIdx),
  }));
  selectedPeriodIdx.value = null;
}

function copyDayToTargets(sourceIdx: number, targetIndices: number[]) {
  const source = props.days[sourceIdx];
  if (!source) return;
  const next = props.days.map((d, idx) =>
    targetIndices.includes(idx)
      ? {
          ...d,
          base_value: source.base_value,
          periods: source.periods.map((p) => ({ ...p })),
        }
      : d
  );
  emit("changeDays", next);
  copyMenuDay.value = null;
  selectedPeriodIdx.value = null;
}

function periodWidthPct(starttime: string, endtime: string): number {
  return Math.max(
    1.2,
    ((timeToMinutes(endtime) - timeToMinutes(starttime)) / 1440) * 100
  );
}
</script>

<template>
  <div class="rounded-xl border border-slate-200/90 bg-white shadow-xs">
    <!-- Card Header -->
    <div class="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 px-4 py-3">
      <div>
        <h3 class="text-sm font-semibold text-slate-900">
          Weekly Heating Schedule
        </h3>
        <p class="text-xs text-slate-500">
          Click any day to view, edit, add, or remove its heating periods below.
        </p>
      </div>
      <div class="flex flex-wrap items-center gap-1.5 text-xs">
        <button
          type="button"
          @click="copyDayToTargets(0, [1, 2, 3, 4])"
          title="Copy Monday's schedule to Tuesday through Friday"
          class="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 font-medium text-slate-700 hover:bg-slate-100"
        >
          <Copy class="h-3.5 w-3.5 text-slate-500" />
          Mon → Tue–Fri
        </button>
        <button
          v-if="selectedDay !== null"
          type="button"
          @click="copyDayToTargets(selectedDay, [0, 1, 2, 3, 4, 5, 6])"
          :title="`Copy ${DAY_FULL[selectedDay]} to all 7 days`"
          class="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 font-medium text-slate-700 hover:bg-slate-100"
        >
          <Copy class="h-3.5 w-3.5 text-slate-500" />
          {{ DAY_SHORT[selectedDay] }} → All Days
        </button>
        <button
          type="button"
          @click="copyDayToTargets(5, [6])"
          title="Copy Saturday to Sunday"
          class="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 font-medium text-slate-700 hover:bg-slate-100"
        >
          Sat → Sun
        </button>
      </div>
    </div>

    <div class="p-4">
      <!-- Hour Ruler -->
      <div class="mb-1.5 hidden grid-cols-[136px_1fr_92px] items-end gap-3 sm:grid">
        <div class="text-[11px] font-medium uppercase tracking-wider text-slate-400">
          Day & Base
        </div>
        <div class="relative h-5 select-none">
          <div
            v-for="h in HOUR_MARKS"
            :key="h"
            :style="{ left: `${(h / 24) * 100}%` }"
            class="absolute bottom-0 -translate-x-1/2 text-[10px] font-medium text-slate-400 tabular-nums"
          >
            {{ String(h).padStart(2, "0") }}:00
          </div>
        </div>
        <div class="text-right text-[11px] font-medium uppercase tracking-wider text-slate-400">
          Actions
        </div>
      </div>

      <!-- 7 Day Accordion Rows -->
      <div class="space-y-2">
        <div
          v-for="(day, dayIdx) in days"
          :key="day.day_name"
          :class="[
            'rounded-xl border transition',
            selectedDay === dayIdx
              ? 'border-amber-300 bg-amber-50/40 shadow-2xs'
              : 'border-slate-200/80 bg-white hover:border-slate-300',
          ]"
        >
          <!-- Day Summary Row -->
          <div
            role="button"
            tabindex="0"
            @click="toggleDayRow(dayIdx)"
            @keydown.enter.self="toggleDayRow(dayIdx)"
            @keydown.space.prevent.self="toggleDayRow(dayIdx)"
            :aria-expanded="selectedDay === dayIdx"
            :class="[
              'grid cursor-pointer grid-cols-1 items-center gap-2.5 px-3 py-2 sm:grid-cols-[136px_1fr_92px] sm:gap-3',
            ]"
          >
            <!-- Day Label + Expand Indicator + Base Temp Stepper -->
            <div class="flex items-center justify-between gap-2 sm:flex-col sm:items-start sm:gap-0.5">
              <div class="flex items-center gap-1.5">
                <ChevronDown
                  v-if="selectedDay === dayIdx"
                  class="h-3.5 w-3.5 text-amber-600"
                />
                <ChevronRight
                  v-else
                  class="h-3.5 w-3.5 text-slate-400"
                />
                <span
                  :class="[
                    'text-xs font-semibold',
                    dayIdx >= 5 ? 'text-amber-700' : 'text-slate-800',
                  ]"
                >
                  {{ DAY_SHORT[dayIdx] }}
                </span>
                <span class="text-[10px] font-medium text-slate-400 tabular-nums">
                  ({{ day.periods.length }})
                </span>
                <span v-if="dayErrors[dayIdx]" :title="dayErrors[dayIdx] ?? undefined">
                  <AlertCircle class="h-3.5 w-3.5 text-rose-500" />
                </span>
              </div>

              <div
                class="inline-flex items-center gap-0.5 rounded-md border border-slate-200 bg-white px-1 py-0.5 text-[11px]"
                @click.stop
              >
                <button
                  type="button"
                  :aria-label="`Decrease ${DAY_FULL[dayIdx]} base temperature`"
                  @click="
                    updateDay(dayIdx, (d) => ({
                      ...d,
                      base_value: clampTemp(d.base_value - 0.5, minTemp, maxTemp),
                    }))
                  "
                  class="rounded p-0.5 text-slate-500 hover:bg-slate-100 hover:text-slate-800"
                >
                  <Minus class="h-2.5 w-2.5" />
                </button>
                <span class="min-w-[34px] text-center font-medium text-slate-700 tabular-nums">
                  {{ day.base_value.toFixed(1) }}°
                </span>
                <button
                  type="button"
                  :aria-label="`Increase ${DAY_FULL[dayIdx]} base temperature`"
                  @click="
                    updateDay(dayIdx, (d) => ({
                      ...d,
                      base_value: clampTemp(d.base_value + 0.5, minTemp, maxTemp),
                    }))
                  "
                  class="rounded p-0.5 text-slate-500 hover:bg-slate-100 hover:text-slate-800"
                >
                  <Plus class="h-2.5 w-2.5" />
                </button>
              </div>
            </div>

            <!-- Read-Only 24h Visualization Bar -->
            <div
              :data-testid="`timeline-bar-${dayIdx}`"
              @click.stop="selectDay(dayIdx)"
              :class="[
                'relative h-9 overflow-hidden rounded-lg border select-none',
                getThermalStyle(day.base_value).border,
                getThermalStyle(day.base_value).bg,
              ]"
            >
              <div
                v-for="h in HOUR_MARKS.slice(1, -1)"
                :key="h"
                :style="{ left: `${(h / 24) * 100}%` }"
                class="pointer-events-none absolute top-0 bottom-0 w-px bg-slate-900/10"
              />

              <div
                v-if="day.periods.length === 0"
                class="pointer-events-none flex h-full items-center justify-center text-[11px] font-medium text-slate-600/80"
              >
                Base {{ day.base_value.toFixed(1) }}°C all day
              </div>

              <div
                v-for="(p, pIdx) in day.periods"
                :key="`${pIdx}-${p.starttime}-${p.endtime}`"
                :style="{
                  left: `${(timeToMinutes(p.starttime) / 1440) * 100}%`,
                  width: `${periodWidthPct(p.starttime, p.endtime)}%`,
                }"
                @click.stop="selectDay(dayIdx, pIdx)"
                :title="`${p.starttime} – ${p.endtime} · ${p.value.toFixed(1)}°C`"
                :class="[
                  'absolute top-1 bottom-1 flex items-center justify-center rounded-md border px-1.5 text-xs font-semibold shadow-2xs transition',
                  getThermalStyle(p.value).bg,
                  getThermalStyle(p.value).border,
                  getThermalStyle(p.value).text,
                  selectedDay === dayIdx && selectedPeriodIdx === pIdx
                    ? 'z-10 ring-2 ring-slate-900/80'
                    : '',
                ]"
              >
                <span class="pointer-events-none truncate text-[11px] tabular-nums">
                  <template v-if="periodWidthPct(p.starttime, p.endtime) > 14">
                    {{ p.starttime }}–{{ p.endtime }} · {{ p.value.toFixed(1) }}°
                  </template>
                  <template v-else-if="periodWidthPct(p.starttime, p.endtime) > 6">
                    {{ p.value.toFixed(1) }}°
                  </template>
                </span>
              </div>
            </div>

            <!-- Row Actions -->
            <div class="relative flex items-center justify-end gap-1" @click.stop>
              <button
                type="button"
                @click="addPeriodToDay(dayIdx)"
                :disabled="day.periods.length >= 13"
                :aria-label="`Add period to ${DAY_FULL[dayIdx]}`"
                :title="`Add period to ${DAY_FULL[dayIdx]}`"
                class="rounded-md border border-slate-200 bg-white p-1.5 text-slate-600 hover:bg-slate-100 hover:text-slate-900 disabled:opacity-40"
              >
                <Plus class="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                @click.stop="copyMenuDay = copyMenuDay === dayIdx ? null : dayIdx"
                :aria-label="`Copy ${DAY_FULL[dayIdx]} to other days`"
                :title="`Copy ${DAY_FULL[dayIdx]} to other days`"
                class="rounded-md border border-slate-200 bg-white p-1.5 text-slate-600 hover:bg-slate-100 hover:text-slate-900"
              >
                <Copy class="h-3.5 w-3.5" />
              </button>

              <div
                v-if="copyMenuDay === dayIdx"
                @click.stop
                class="absolute top-9 right-0 z-30 w-44 rounded-lg border border-slate-200 bg-white p-1 shadow-lg"
              >
                <button
                  type="button"
                  @click="copyDayToTargets(dayIdx, [0, 1, 2, 3, 4])"
                  class="w-full rounded px-2.5 py-1.5 text-left text-xs text-slate-700 hover:bg-slate-100"
                >
                  Copy to Weekdays (Mon–Fri)
                </button>
                <button
                  type="button"
                  @click="copyDayToTargets(dayIdx, [5, 6])"
                  class="w-full rounded px-2.5 py-1.5 text-left text-xs text-slate-700 hover:bg-slate-100"
                >
                  Copy to Weekend (Sat–Sun)
                </button>
                <button
                  type="button"
                  @click="copyDayToTargets(dayIdx, [0, 1, 2, 3, 4, 5, 6])"
                  class="w-full rounded px-2.5 py-1.5 text-left text-xs text-slate-700 hover:bg-slate-100"
                >
                  Copy to All 7 Days
                </button>
              </div>
            </div>
          </div>

          <!-- Inline Selected Day Period Editor (shown directly below the selected day) -->
          <div
            v-if="selectedDay === dayIdx"
            class="border-t border-amber-200/80 bg-white/95 px-3.5 py-3 rounded-b-xl"
          >
            <div class="mb-2.5 flex flex-wrap items-center justify-between gap-2">
              <div class="flex items-center gap-2 text-xs">
                <Clock class="h-3.5 w-3.5 text-amber-600" />
                <span class="font-semibold text-slate-900">
                  {{ DAY_FULL[dayIdx] }} Periods
                </span>
                <span class="text-slate-500 tabular-nums">
                  · {{ day.periods.length }}
                  {{ day.periods.length === 1 ? "period" : "periods" }}
                  ({{ formatDurationHours(totalHeatedMinutes(day)) }} heated) ·
                  Base {{ day.base_value.toFixed(1) }}°C
                </span>
              </div>

              <button
                type="button"
                @click="addPeriodToDay(dayIdx)"
                :disabled="day.periods.length >= 13"
                class="inline-flex items-center gap-1 rounded-lg bg-slate-900 px-2.5 py-1 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-40"
              >
                <Plus class="h-3.5 w-3.5" />
                Add Period
              </button>
            </div>

            <div
              v-if="dayErrors[dayIdx]"
              class="mb-2.5 flex items-center gap-2 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-medium text-rose-800"
            >
              <AlertCircle class="h-4 w-4 shrink-0 text-rose-600" />
              {{ dayErrors[dayIdx] }}
            </div>

            <div
              v-if="day.periods.length === 0"
              class="rounded-lg border border-dashed border-slate-200 bg-slate-50/70 px-4 py-4 text-center text-xs text-slate-500"
            >
              No heating periods on {{ DAY_FULL[dayIdx] }}. The room stays at its
              <span class="font-semibold text-slate-700">{{ day.base_value.toFixed(1) }}°C</span>
              base temperature all day.
            </div>

            <div v-else class="space-y-2">
              <div
                v-for="(period, pIdx) in day.periods"
                :key="pIdx"
                @click="selectedPeriodIdx = pIdx"
                :class="[
                  'flex flex-wrap items-center justify-between gap-2.5 rounded-lg border px-3 py-2 transition',
                  selectedPeriodIdx === pIdx
                    ? 'border-amber-300 bg-amber-50/60'
                    : 'border-slate-200 bg-white hover:bg-slate-50/70',
                ]"
              >
                <div class="flex flex-wrap items-center gap-2.5">
                  <span
                    :class="['h-3 w-3 rounded-full', getThermalStyle(period.value).pillBg]"
                    :title="`${period.value.toFixed(1)}°C`"
                  />
                  <span class="text-xs font-medium text-slate-400 tabular-nums">
                    #{{ pIdx + 1 }}
                  </span>

                  <label class="flex items-center gap-1.5 text-xs text-slate-600">
                    <span>From</span>
                    <select
                      :aria-label="`Period ${pIdx + 1} start time`"
                      :value="period.starttime"
                      @change="
                        (e) =>
                          updatePeriodStart(
                            dayIdx,
                            pIdx,
                            (e.target as HTMLSelectElement).value
                          )
                      "
                      class="rounded-md border border-slate-200 bg-white px-2 py-1 text-xs font-medium text-slate-800 tabular-nums focus:border-amber-500 focus:outline-none"
                    >
                      <option
                        v-for="opt in buildTimeOptions(period.starttime).slice(0, -1)"
                        :key="opt"
                        :value="opt"
                      >
                        {{ opt }}
                      </option>
                    </select>
                  </label>

                  <label class="flex items-center gap-1.5 text-xs text-slate-600">
                    <span>To</span>
                    <select
                      :aria-label="`Period ${pIdx + 1} end time`"
                      :value="period.endtime"
                      @change="
                        (e) =>
                          updatePeriodEnd(
                            dayIdx,
                            pIdx,
                            (e.target as HTMLSelectElement).value
                          )
                      "
                      class="rounded-md border border-slate-200 bg-white px-2 py-1 text-xs font-medium text-slate-800 tabular-nums focus:border-amber-500 focus:outline-none"
                    >
                      <option
                        v-for="opt in buildTimeOptions(period.endtime).slice(1)"
                        :key="opt"
                        :value="opt"
                      >
                        {{ opt }}
                      </option>
                    </select>
                  </label>
                </div>

                <div class="flex flex-wrap items-center gap-2">
                  <div class="hidden items-center gap-1 sm:flex">
                    <button
                      v-for="chip in quickTempChips"
                      :key="chip"
                      type="button"
                      @click.stop="
                        updateDay(dayIdx, (d) => ({
                          ...d,
                          periods: d.periods.map((item, idx) =>
                            idx === pIdx ? { ...item, value: chip } : item
                          ),
                        }))
                      "
                      :class="[
                        'rounded-md px-2 py-1 text-[11px] font-medium tabular-nums transition',
                        period.value === chip
                          ? 'bg-slate-900 text-white'
                          : 'bg-slate-100 text-slate-600 hover:bg-slate-200',
                      ]"
                    >
                      {{ chip.toFixed(chip % 1 === 0 ? 0 : 1) }}°
                    </button>
                  </div>

                  <div class="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-1.5 py-1">
                    <button
                      type="button"
                      :aria-label="`Decrease period ${pIdx + 1} temperature`"
                      @click.stop="
                        updateDay(dayIdx, (d) => ({
                          ...d,
                          periods: d.periods.map((item, idx) =>
                            idx === pIdx
                              ? {
                                  ...item,
                                  value: clampTemp(item.value - 0.5, minTemp, maxTemp),
                                }
                              : item
                          ),
                        }))
                      "
                      class="rounded p-0.5 text-slate-600 hover:bg-slate-100"
                    >
                      <Minus class="h-3.5 w-3.5" />
                    </button>
                    <span class="min-w-[46px] text-center text-xs font-bold text-slate-900 tabular-nums">
                      {{ period.value.toFixed(1) }}°C
                    </span>
                    <button
                      type="button"
                      :aria-label="`Increase period ${pIdx + 1} temperature`"
                      @click.stop="
                        updateDay(dayIdx, (d) => ({
                          ...d,
                          periods: d.periods.map((item, idx) =>
                            idx === pIdx
                              ? {
                                  ...item,
                                  value: clampTemp(item.value + 0.5, minTemp, maxTemp),
                                }
                              : item
                          ),
                        }))
                      "
                      class="rounded p-0.5 text-slate-600 hover:bg-slate-100"
                    >
                      <Plus class="h-3.5 w-3.5" />
                    </button>
                  </div>

                  <button
                    type="button"
                    :aria-label="`Delete period ${pIdx + 1}`"
                    title="Remove period"
                    @click.stop="removePeriod(dayIdx, pIdx)"
                    class="rounded-lg p-1.5 text-slate-400 hover:bg-rose-50 hover:text-rose-600"
                  >
                    <Trash2 class="h-4 w-4" />
                  </button>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>
