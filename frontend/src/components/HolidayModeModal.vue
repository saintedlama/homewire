<script setup lang="ts">
import { computed, ref } from "vue";
import { CalendarClock, Loader2, Minus, Palmtree, Plus, X } from "lucide-vue-next";
import { clampTemp } from "../utils/schedule";

const props = defineProps<{
  currentEndTime: string | null;
  ecoTemperature: number | null;
  isHolidayActive: boolean;
  saving: boolean;
}>();

const emit = defineEmits<{
  close: [];
  confirm: [payload: { end_time: string; temperature: number }];
  deactivate: [];
}>();

function toLocalDateTimeInput(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function parseHmipOrIsoToInput(raw: string | null): string {
  if (raw) {
    const m = /^(\d{4})[-_](\d{2})[-_](\d{2})[T ](\d{2}):(\d{2})/.exec(raw.trim());
    if (m) {
      return `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}`;
    }
  }
  const d = new Date();
  d.setDate(d.getDate() + 3);
  d.setHours(18, 0, 0, 0);
  return toLocalDateTimeInput(d);
}

const minDateTimeLocal = computed(() => toLocalDateTimeInput(new Date()));
const endTimeInput = ref(parseHmipOrIsoToInput(props.currentEndTime));
const temperature = ref(
  clampTemp(props.ecoTemperature ?? 16.0, 4.5, 30.5)
);

const QUICK_TEMPS = [12.0, 15.0, 17.0, 19.0];

const validationError = computed(() => {
  if (!endTimeInput.value) {
    return "Please choose a return date and time.";
  }
  const parsed = new Date(endTimeInput.value);
  if (Number.isNaN(parsed.getTime())) {
    return "Please enter a valid date and time.";
  }
  if (parsed.getTime() <= Date.now()) {
    return "Return date and time must be in the future.";
  }
  return null;
});

function handleSubmit() {
  if (validationError.value || props.saving) return;
  emit("confirm", {
    end_time: endTimeInput.value,
    temperature: temperature.value,
  });
}
</script>

<template>
  <div
    class="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4 backdrop-blur-xs"
    @click.self="emit('close')"
  >
    <div class="w-full max-w-md overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl">
      <!-- Header -->
      <div class="flex items-center justify-between border-b border-slate-100 px-5 py-4">
        <div class="flex items-center gap-2.5">
          <div class="flex h-8 w-8 items-center justify-center rounded-lg bg-amber-100 text-amber-700">
            <Palmtree class="h-4 w-4" />
          </div>
          <div>
            <h3 class="text-sm font-bold text-slate-900">
              Holiday Mode
            </h3>
            <p class="text-xs text-slate-500">
              Hold a steady home temperature until you return.
            </p>
          </div>
        </div>
        <button
          type="button"
          aria-label="Close Holiday mode modal"
          @click="emit('close')"
          class="rounded-lg p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
        >
          <X class="h-4 w-4" />
        </button>
      </div>

      <!-- Body -->
      <form class="space-y-4 p-5" @submit.prevent="handleSubmit">
        <div>
          <label class="mb-1.5 flex items-center gap-1.5 text-xs font-semibold text-slate-700">
            <CalendarClock class="h-3.5 w-3.5 text-amber-600" />
            <span>Return Date & Time</span>
          </label>
          <input
            v-model="endTimeInput"
            type="datetime-local"
            :min="minDateTimeLocal"
            required
            aria-label="Holiday return date and time"
            class="w-full rounded-lg border border-slate-200 bg-slate-50/70 px-3 py-2 text-xs font-medium text-slate-900 focus:border-amber-500 focus:bg-white focus:outline-none"
          />
          <p class="mt-1 text-[11px] text-slate-500">
            Automatic schedules resume across all rooms at this time.
          </p>
        </div>

        <div>
          <span class="mb-1.5 block text-xs font-semibold text-slate-700">
            Holiday Temperature
          </span>
          <div class="flex flex-wrap items-center justify-between gap-2">
            <div class="flex items-center gap-1">
              <button
                v-for="chip in QUICK_TEMPS"
                :key="chip"
                type="button"
                @click="temperature = chip"
                :class="[
                  'rounded-md px-2.5 py-1.5 text-xs font-medium tabular-nums transition',
                  temperature === chip
                    ? 'bg-slate-900 text-white'
                    : 'bg-slate-100 text-slate-600 hover:bg-slate-200',
                ]"
              >
                {{ chip.toFixed(0) }}°
              </button>
            </div>

            <div class="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2 py-1">
              <button
                type="button"
                aria-label="Decrease holiday temperature"
                @click="temperature = clampTemp(temperature - 0.5, 4.5, 30.5)"
                class="rounded p-1 text-slate-600 hover:bg-slate-100"
              >
                <Minus class="h-3.5 w-3.5" />
              </button>
              <span class="min-w-[52px] text-center text-xs font-bold text-slate-900 tabular-nums">
                {{ temperature.toFixed(1) }}°C
              </span>
              <button
                type="button"
                aria-label="Increase holiday temperature"
                @click="temperature = clampTemp(temperature + 0.5, 4.5, 30.5)"
                class="rounded p-1 text-slate-600 hover:bg-slate-100"
              >
                <Plus class="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
        </div>

        <p
          v-if="validationError"
          class="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-medium text-rose-700"
        >
          {{ validationError }}
        </p>

        <!-- Footer -->
        <div class="flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 pt-4">
          <button
            v-if="isHolidayActive"
            type="button"
            :disabled="saving"
            @click="emit('deactivate')"
            class="rounded-lg border border-rose-200 bg-rose-50 px-3 py-1.5 text-xs font-medium text-rose-700 hover:bg-rose-100 disabled:opacity-40"
          >
            End Holiday Now
          </button>
          <span v-else />

          <div class="flex items-center gap-2">
            <button
              type="button"
              :disabled="saving"
              @click="emit('close')"
              class="rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
            >
              Cancel
            </button>
            <button
              type="submit"
              :disabled="Boolean(validationError) || saving"
              class="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-4 py-1.5 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-40"
            >
              <Loader2 v-if="saving" class="h-3.5 w-3.5 animate-spin" />
              <span>{{ isHolidayActive ? "Update Holiday" : "Activate Holiday Mode" }}</span>
            </button>
          </div>
        </div>
      </form>
    </div>
  </div>
</template>
