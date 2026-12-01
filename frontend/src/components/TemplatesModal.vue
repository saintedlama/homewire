<script setup lang="ts">
import { onMounted, ref } from "vue";
import {
  AlertCircle,
  BookmarkPlus,
  Check,
  Sparkles,
  Trash2,
  X,
} from "lucide-vue-next";
import type { ProfileDay, ScheduleTemplate } from "../types";
import {
  cloneDays,
  DAY_SHORT,
  getThermalStyle,
  timeToMinutes,
} from "../utils/schedule";
import {
  createCustomTemplate,
  deleteCustomTemplate,
  listCustomTemplates,
} from "../utils/templatesStorage";

const props = defineProps<{
  currentDays: ProfileDay[];
  currentProfileName: string;
}>();

const emit = defineEmits<{
  close: [];
  apply: [days: ProfileDay[], templateName: string];
}>();

const templates = ref<ScheduleTemplate[]>(listCustomTemplates());
const error = ref<string | null>(null);

const newName = ref("");
const newDesc = ref("");

onMounted(() => {
  templates.value = listCustomTemplates();
});

function handleSaveCurrent() {
  if (!newName.value.trim()) return;
  error.value = null;
  try {
    const created = createCustomTemplate({
      name: newName.value.trim(),
      description: newDesc.value.trim(),
      days: cloneDays(props.currentDays),
    });
    templates.value = [...templates.value, created];
    newName.value = "";
    newDesc.value = "";
  } catch (err) {
    error.value =
      err instanceof Error ? err.message : "Failed saving template";
  }
}

function handleDelete(id: string) {
  error.value = null;
  try {
    deleteCustomTemplate(id);
    templates.value = templates.value.filter((t) => t.id !== id);
  } catch (err) {
    error.value =
      err instanceof Error ? err.message : "Failed deleting template";
  }
}

function handleApply(tpl: ScheduleTemplate) {
  emit("apply", cloneDays(tpl.days), tpl.name);
}

function periodLeft(start: string): string {
  return `${(timeToMinutes(start) / 1440) * 100}%`;
}

function periodWidth(start: string, end: string): string {
  const pct = ((timeToMinutes(end) - timeToMinutes(start)) / 1440) * 100;
  return `${Math.max(1.5, pct)}%`;
}
</script>

<template>
  <div
    class="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/45 p-4 backdrop-blur-[2px]"
    @click.self="emit('close')"
  >
    <div class="flex max-h-[85vh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-xl">
      <div class="flex items-center justify-between border-b border-slate-100 px-5 py-4">
        <div class="flex items-center gap-2.5">
          <div class="flex h-8 w-8 items-center justify-center rounded-lg bg-amber-100 text-amber-700">
            <Sparkles class="h-4 w-4" />
          </div>
          <div>
            <h3 class="text-sm font-semibold text-slate-900">
              Saved Schedule Templates
            </h3>
            <p class="text-xs text-slate-500">
              Apply a saved template or save <span class="font-medium">{{ currentProfileName }}</span> locally in this browser
            </p>
          </div>
        </div>
        <button
          type="button"
          @click="emit('close')"
          class="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
        >
          <X class="h-4 w-4" />
        </button>
      </div>

      <div class="flex-1 space-y-4 overflow-y-auto p-5">
        <!-- Save current draft as template -->
        <form
          @submit.prevent="handleSaveCurrent"
          class="rounded-xl border border-slate-200 bg-slate-50/70 p-3.5"
        >
          <div class="mb-2 flex items-center justify-between gap-2 text-xs">
            <div class="flex items-center gap-1.5 font-semibold text-slate-800">
              <BookmarkPlus class="h-3.5 w-3.5 text-amber-600" />
              Save Current Schedule as Template
            </div>
            <span class="text-[11px] text-slate-500">Saved locally in this browser</span>
          </div>
          <div class="flex flex-col gap-2 sm:flex-row">
            <input
              v-model="newName"
              type="text"
              maxlength="60"
              placeholder="Template name (e.g., Kids Bedroom)"
              class="flex-1 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs text-slate-900 focus:border-amber-500 focus:outline-none"
            />
            <input
              v-model="newDesc"
              type="text"
              maxlength="160"
              placeholder="Optional note"
              class="flex-1 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs text-slate-900 focus:border-amber-500 focus:outline-none"
            />
            <button
              type="submit"
              :disabled="!newName.trim()"
              class="inline-flex items-center justify-center gap-1 rounded-lg bg-slate-900 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-40"
            >
              Save
            </button>
          </div>
        </form>

        <div
          v-if="error"
          class="flex items-start gap-2 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-800"
        >
          <AlertCircle class="mt-0.5 h-4 w-4 shrink-0 text-rose-600" />
          <span>{{ error }}</span>
        </div>

        <div
          v-if="templates.length === 0"
          class="rounded-xl border border-dashed border-slate-200 bg-slate-50/50 px-4 py-8 text-center text-xs text-slate-500"
        >
          No saved templates yet. Save your current schedule above to reuse it across rooms.
        </div>

        <div v-else class="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div
            v-for="tpl in templates"
            :key="tpl.id"
            class="flex flex-col justify-between rounded-xl border border-slate-200 bg-white p-3.5 transition hover:border-amber-300"
          >
            <div>
              <div class="flex items-start justify-between gap-2">
                <div>
                  <h4 class="text-xs font-semibold text-slate-900">
                    {{ tpl.name }}
                  </h4>
                  <p v-if="tpl.description" class="mt-0.5 text-[11px] text-slate-500">
                    {{ tpl.description }}
                  </p>
                </div>

                <button
                  type="button"
                  @click="handleDelete(tpl.id)"
                  title="Delete saved template"
                  class="rounded p-1 text-slate-400 hover:bg-rose-50 hover:text-rose-600"
                >
                  <Trash2 class="h-3.5 w-3.5" />
                </button>
              </div>

              <!-- 7-day mini sparkbars -->
              <div class="mt-3 space-y-1">
                <div
                  v-for="(day, idx) in tpl.days"
                  :key="day.day_name"
                  class="flex items-center gap-1.5"
                >
                  <span class="w-6 text-[10px] font-medium text-slate-400">
                    {{ DAY_SHORT[idx] }}
                  </span>
                  <div
                    :class="[
                      'relative h-2 flex-1 overflow-hidden rounded-full',
                      getThermalStyle(day.base_value).bg,
                    ]"
                  >
                    <div
                      v-for="(p, pIdx) in day.periods"
                      :key="pIdx"
                      :style="{ left: periodLeft(p.starttime), width: periodWidth(p.starttime, p.endtime) }"
                      :class="['absolute top-0 bottom-0', getThermalStyle(p.value).pillBg]"
                    />
                  </div>
                </div>
              </div>
            </div>

            <button
              type="button"
              @click="handleApply(tpl)"
              class="mt-3 inline-flex w-full items-center justify-center gap-1.5 rounded-lg border border-slate-200 bg-slate-50 py-1.5 text-xs font-semibold text-slate-800 hover:border-amber-300 hover:bg-amber-50"
            >
              <Check class="h-3.5 w-3.5 text-amber-600" />
              Apply to Draft
            </button>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>
