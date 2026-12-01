<script setup lang="ts">
import { computed, ref } from "vue";
import {
  AlertCircle,
  Check,
  CheckCircle2,
  Copy,
  Loader2,
  X,
} from "lucide-vue-next";
import { api } from "../api";
import type { CopyProfileResultItem, HeatingRoom, ProfileDay } from "../types";

const props = defineProps<{
  rooms: HeatingRoom[];
  sourceRoom: HeatingRoom;
  sourceProfileIndex: string;
  sourceProfileName: string;
  sourceRawName?: string;
  sourceDays?: ProfileDay[];
  isDirty: boolean;
  saveBeforeCopy: () => Promise<boolean>;
}>();

const emit = defineEmits<{
  close: [];
  completed: [
    results: CopyProfileResultItem[],
    meta: {
      copyName: boolean;
      copiedName: string;
      activateOnTarget: boolean;
    },
  ];
}>();

const eligibleRooms = computed(() =>
  props.rooms.filter((r) => r.id !== props.sourceRoom.id)
);

const selectedRoomIds = ref<string[]>([]);
const targetProfileIndex = ref(props.sourceProfileIndex);
const copyName = ref(true);
const activateOnTarget = ref(false);
const copying = ref(false);
const error = ref<string | null>(null);
const results = ref<CopyProfileResultItem[] | null>(null);

const profileOptions = [
  { value: "PROFILE_1", label: "Profile 1" },
  { value: "PROFILE_2", label: "Profile 2" },
  { value: "PROFILE_3", label: "Profile 3" },
];

const allSelected = computed(
  () =>
    eligibleRooms.value.length > 0 &&
    selectedRoomIds.value.length === eligibleRooms.value.length
);

function toggleRoom(id: string) {
  if (selectedRoomIds.value.includes(id)) {
    selectedRoomIds.value = selectedRoomIds.value.filter((x) => x !== id);
  } else {
    selectedRoomIds.value = [...selectedRoomIds.value, id];
  }
}

function toggleAll() {
  if (allSelected.value) {
    selectedRoomIds.value = [];
  } else {
    selectedRoomIds.value = eligibleRooms.value.map((r) => r.id);
  }
}

async function handleCopy() {
  if (selectedRoomIds.value.length === 0) return;
  copying.value = true;
  error.value = null;
  try {
    if (props.isDirty) {
      const ok = await props.saveBeforeCopy();
      if (!ok) {
        error.value =
          "Please fix validation errors in your draft before copying.";
        return;
      }
    }
    const resp = await api.copyProfile({
      source_group_id: props.sourceRoom.id,
      source_profile_index: props.sourceProfileIndex,
      ...(props.sourceDays && props.sourceDays.length === 7
        ? {
            source_name: props.sourceRawName ?? "",
            source_days: props.sourceDays,
          }
        : {}),
      targets: selectedRoomIds.value.map((group_id) => ({
        group_id,
        profile_index: targetProfileIndex.value,
      })),
      copy_name: copyName.value,
      activate_on_target: activateOnTarget.value,
    });
    results.value = resp.results;
    emit("completed", resp.results, {
      copyName: copyName.value,
      copiedName: props.sourceRawName ?? "",
      activateOnTarget: activateOnTarget.value,
    });
  } catch (err) {
    error.value =
      err instanceof Error ? err.message : "Failed copying schedule to rooms.";
  } finally {
    copying.value = false;
  }
}
</script>

<template>
  <div
    class="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/45 p-4 backdrop-blur-[2px]"
    @click.self="emit('close')"
  >
    <div class="w-full max-w-lg overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-xl">
      <div class="flex items-center justify-between border-b border-slate-100 px-5 py-4">
        <div class="flex items-center gap-2.5">
          <div class="flex h-8 w-8 items-center justify-center rounded-lg bg-amber-100 text-amber-700">
            <Copy class="h-4 w-4" />
          </div>
          <div>
            <h3 class="text-sm font-semibold text-slate-900">
              Copy Schedule to Other Rooms
            </h3>
            <p class="text-xs text-slate-500">
              Source: <span class="font-medium text-slate-700">{{ sourceRoom.label }}</span> ·
              {{ sourceProfileName }}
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

      <div class="max-h-[70vh] space-y-4 overflow-y-auto p-5">
        <div
          v-if="isDirty && !results"
          class="flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900"
        >
          <AlertCircle class="mt-0.5 h-4 w-4 shrink-0 text-amber-600" />
          <span>
            You have unsaved edits in the current draft. They will be saved to the
            Access Point before copying.
          </span>
        </div>

        <template v-if="results">
          <div class="space-y-2">
            <p class="text-xs font-semibold text-slate-700">Copy Results</p>
            <div
              v-for="item in results"
              :key="`${item.group_id}-${item.profile_index}`"
              :class="[
                'flex items-center justify-between rounded-lg border px-3 py-2 text-xs',
                item.success
                  ? 'border-emerald-200 bg-emerald-50 text-emerald-900'
                  : 'border-rose-200 bg-rose-50 text-rose-900',
              ]"
            >
              <div class="flex items-center gap-2">
                <CheckCircle2 v-if="item.success" class="h-4 w-4 text-emerald-600" />
                <AlertCircle v-else class="h-4 w-4 text-rose-600" />
                <span class="font-medium">{{ item.room_label }}</span>
                <span class="text-[11px] opacity-75">({{ item.profile_index }})</span>
              </div>
              <span class="text-[11px]">
                {{ item.success ? "Copied" : item.error || "Failed" }}
              </span>
            </div>
          </div>
        </template>

        <template v-else>
          <!-- Room selection -->
          <div>
            <div class="mb-2 flex items-center justify-between">
              <span class="text-xs font-semibold text-slate-700">
                Select Target Rooms ({{ selectedRoomIds.length }}/{{ eligibleRooms.length }})
              </span>
              <button
                v-if="eligibleRooms.length > 0"
                type="button"
                @click="toggleAll"
                class="text-xs font-medium text-amber-700 hover:text-amber-800"
              >
                {{ allSelected ? "Clear all" : "Select all" }}
              </button>
            </div>

            <div
              v-if="eligibleRooms.length === 0"
              class="rounded-lg border border-dashed border-slate-200 p-4 text-center text-xs text-slate-500"
            >
              No other heating rooms available in this home.
            </div>

            <div v-else class="grid max-h-52 grid-cols-1 gap-1.5 overflow-y-auto sm:grid-cols-2">
              <button
                v-for="room in eligibleRooms"
                :key="room.id"
                type="button"
                @click="toggleRoom(room.id)"
                :class="[
                  'flex items-center justify-between rounded-lg border px-3 py-2 text-left text-xs transition',
                  selectedRoomIds.includes(room.id)
                    ? 'border-amber-400 bg-amber-50 text-slate-900'
                    : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50',
                ]"
              >
                <div class="min-w-0">
                  <div class="truncate font-medium">{{ room.label }}</div>
                  <div class="text-[11px] text-slate-500 tabular-nums">
                    {{
                      room.actual_temperature !== null
                        ? `${room.actual_temperature.toFixed(1)}°C`
                        : "—"
                    }}
                    · Active: {{ room.active_profile_index ?? "—" }}
                  </div>
                </div>
                <span
                  :class="[
                    'ml-2 flex h-4 w-4 shrink-0 items-center justify-center rounded border',
                    selectedRoomIds.includes(room.id)
                      ? 'border-amber-600 bg-amber-600 text-white'
                      : 'border-slate-300 bg-white',
                  ]"
                >
                  <Check v-if="selectedRoomIds.includes(room.id)" class="h-3 w-3" />
                </span>
              </button>
            </div>
          </div>

          <!-- Target profile slot -->
          <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <label class="block text-xs">
              <span class="mb-1 block font-semibold text-slate-700">Target Profile Slot</span>
              <select
                v-model="targetProfileIndex"
                class="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-2 text-xs font-medium text-slate-800 focus:border-amber-500 focus:outline-none"
              >
                <option v-for="opt in profileOptions" :key="opt.value" :value="opt.value">
                  {{ opt.label }}
                </option>
              </select>
            </label>

            <div class="flex flex-col justify-end gap-2 text-xs text-slate-700">
              <label class="flex cursor-pointer items-center gap-2">
                <input
                  v-model="copyName"
                  type="checkbox"
                  class="rounded border-slate-300 text-amber-600 focus:ring-amber-500"
                />
                <span>Also copy profile name</span>
              </label>
              <label class="flex cursor-pointer items-center gap-2">
                <input
                  v-model="activateOnTarget"
                  type="checkbox"
                  class="rounded border-slate-300 text-amber-600 focus:ring-amber-500"
                />
                <span>Activate slot on target rooms</span>
              </label>
            </div>
          </div>

          <div
            v-if="error"
            class="flex items-start gap-2 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-800"
          >
            <AlertCircle class="mt-0.5 h-4 w-4 shrink-0 text-rose-600" />
            <span>{{ error }}</span>
          </div>
        </template>
      </div>

      <div class="flex items-center justify-end gap-2 border-t border-slate-100 bg-slate-50/70 px-5 py-3">
        <button
          type="button"
          @click="emit('close')"
          class="rounded-lg border border-slate-200 bg-white px-3.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
        >
          {{ results ? "Done" : "Cancel" }}
        </button>
        <button
          v-if="!results"
          type="button"
          :disabled="copying || selectedRoomIds.length === 0"
          @click="handleCopy"
          class="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-4 py-1.5 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-40"
        >
          <Loader2 v-if="copying" class="h-3.5 w-3.5 animate-spin" />
          <Copy v-else class="h-3.5 w-3.5" />
          Copy to {{ selectedRoomIds.length }}
          {{ selectedRoomIds.length === 1 ? "Room" : "Rooms" }}
        </button>
      </div>
    </div>
  </div>
</template>
