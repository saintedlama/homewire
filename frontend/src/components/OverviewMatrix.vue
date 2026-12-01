<script setup lang="ts">
import { computed, ref } from "vue";
import {
  AlertTriangle,
  ArrowUpRight,
  Download,
  Flame,
  Loader2,
  RefreshCw,
} from "lucide-vue-next";
import { api } from "../api";
import type { HeatingProfileDetail, HeatingRoom, OverviewTarget } from "../types";
import {
  DAY_SHORT,
  getThermalStyle,
  timeToMinutes,
} from "../utils/schedule";

const BATCH_SIZE = 2;
const BATCH_PAUSE_MS = 180;

const props = defineProps<{
  rooms: HeatingRoom[];
  profileCache: Record<string, HeatingProfileDetail>;
}>();

const emit = defineEmits<{
  selectRoom: [roomId: string];
  profilesLoaded: [profiles: Record<string, HeatingProfileDetail>];
}>();

const loadingAll = ref(false);
const loadingProgress = ref<{ done: number; total: number } | null>(null);
const loadingRoomIds = ref<Record<string, boolean>>({});
const error = ref<string | null>(null);

function activeProfileIndexForRoom(room: HeatingRoom): string {
  return room.active_profile_index ?? room.profiles[0]?.index ?? "PROFILE_1";
}

function cacheKeyForRoom(room: HeatingRoom): string {
  return `${room.id}:${activeProfileIndexForRoom(room)}`;
}

function activeProfileForRoom(room: HeatingRoom): HeatingProfileDetail | null {
  return props.profileCache[cacheKeyForRoom(room)] ?? null;
}

function activeDisplayNameForRoom(room: HeatingRoom): string {
  const cached = activeProfileForRoom(room);
  if (cached) return cached.display_name;
  const idx = activeProfileIndexForRoom(room);
  const summary = room.profiles.find((p) => p.index === idx);
  return summary?.display_name ?? idx;
}

function targetForRoom(room: HeatingRoom): OverviewTarget {
  const idx = activeProfileIndexForRoom(room);
  const summary = room.profiles.find((p) => p.index === idx);
  return {
    group_id: room.id,
    profile_index: idx,
    profile_name: summary?.name ?? "",
    profile_id: summary?.id,
    visible: summary?.visible ?? true,
    enabled: summary?.enabled ?? true,
    is_active: summary?.is_active ?? true,
  };
}

const missingRooms = computed(() =>
  props.rooms.filter((room) => !activeProfileForRoom(room))
);

async function fetchRoomsInBatches(roomsToLoad: HeatingRoom[]) {
  if (roomsToLoad.length === 0) return;
  loadingAll.value = true;
  loadingProgress.value = { done: 0, total: roomsToLoad.length };
  error.value = null;

  try {
    for (let i = 0; i < roomsToLoad.length; i += BATCH_SIZE) {
      const batchRooms = roomsToLoad.slice(i, i + BATCH_SIZE);
      const flags = { ...loadingRoomIds.value };
      for (const r of batchRooms) flags[r.id] = true;
      loadingRoomIds.value = flags;

      try {
        const res = await api.getOverviewProfiles(
          batchRooms.map(targetForRoom)
        );
        const loaded: Record<string, HeatingProfileDetail> = {};
        for (const [k, detail] of Object.entries(res.profiles)) {
          if (detail) loaded[k] = detail;
        }
        if (Object.keys(loaded).length > 0) {
          emit("profilesLoaded", loaded);
        }
        const firstErr = Object.values(res.errors ?? {})[0];
        if (firstErr && !error.value) {
          error.value = firstErr;
        }
      } finally {
        const nextFlags = { ...loadingRoomIds.value };
        for (const r of batchRooms) delete nextFlags[r.id];
        loadingRoomIds.value = nextFlags;
      }

      loadingProgress.value = {
        done: Math.min(roomsToLoad.length, i + batchRooms.length),
        total: roomsToLoad.length,
      };

      if (i + BATCH_SIZE < roomsToLoad.length) {
        await new Promise((r) => window.setTimeout(r, BATCH_PAUSE_MS));
      }
    }
  } catch (err) {
    error.value =
      err instanceof Error ? err.message : "Failed loading room profiles";
  } finally {
    loadingAll.value = false;
    loadingProgress.value = null;
  }
}

async function loadSingleRoom(room: HeatingRoom) {
  if (loadingRoomIds.value[room.id] || loadingAll.value) return;
  error.value = null;
  loadingRoomIds.value = { ...loadingRoomIds.value, [room.id]: true };
  try {
    const res = await api.getOverviewProfiles([targetForRoom(room)]);
    const key = cacheKeyForRoom(room);
    const detail = res.profiles[key];
    if (detail) {
      emit("profilesLoaded", { [key]: detail });
    } else if (res.errors?.[key]) {
      error.value = res.errors[key];
    }
  } catch (err) {
    error.value =
      err instanceof Error ? err.message : `Failed loading schedule for ${room.label}`;
  } finally {
    const next = { ...loadingRoomIds.value };
    delete next[room.id];
    loadingRoomIds.value = next;
  }
}

function handleHeaderAction() {
  if (missingRooms.value.length > 0) {
    fetchRoomsInBatches(missingRooms.value);
  } else {
    fetchRoomsInBatches(props.rooms);
  }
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
  <div class="space-y-4">
    <div class="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200/90 bg-white px-4 py-3 shadow-xs">
      <div>
        <h2 class="text-sm font-semibold text-slate-900">
          All Rooms — Active Weekly Schedules
        </h2>
        <p class="text-xs text-slate-500">
          Live telemetry loads with zero extra requests. Schedules load on demand and stay cached in this browser.
        </p>
      </div>
      <button
        v-if="rooms.length > 0"
        type="button"
        :disabled="loadingAll"
        @click="handleHeaderAction"
        class="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100 disabled:opacity-50"
      >
        <Loader2 v-if="loadingAll" class="h-3.5 w-3.5 animate-spin text-amber-600" />
        <Download v-else-if="missingRooms.length > 0" class="h-3.5 w-3.5 text-amber-600" />
        <RefreshCw v-else class="h-3.5 w-3.5" />
        <template v-if="loadingProgress">
          Loading {{ loadingProgress.done }}/{{ loadingProgress.total }}…
        </template>
        <template v-else-if="missingRooms.length > 0">
          Load Schedules ({{ missingRooms.length }})
        </template>
        <template v-else>
          Reload Schedules
        </template>
      </button>
    </div>

    <div
      v-if="error"
      class="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-xs text-rose-800"
    >
      {{ error }}
    </div>

    <div
      v-if="rooms.length === 0"
      class="rounded-xl border border-dashed border-slate-300 bg-white p-10 text-center text-xs text-slate-500"
    >
      No heating rooms found on your Access Point.
    </div>

    <div v-else class="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
      <div
        v-for="room in rooms"
        :key="room.id"
        role="button"
        tabindex="0"
        @click="emit('selectRoom', room.id)"
        @keydown.enter.self="emit('selectRoom', room.id)"
        @keydown.space.prevent.self="emit('selectRoom', room.id)"
        class="group flex cursor-pointer flex-col justify-between rounded-xl border border-slate-200/90 bg-white p-4 text-left shadow-xs transition hover:border-amber-400 hover:shadow-sm"
      >
        <div>
          <div class="flex items-start justify-between gap-2">
            <div class="min-w-0">
              <div class="flex items-center gap-1.5">
                <h3 class="truncate text-sm font-semibold text-slate-900 group-hover:text-amber-700">
                  {{ room.label }}
                </h3>
                <AlertTriangle
                  v-if="room.low_bat || room.unreach"
                  class="h-3.5 w-3.5 shrink-0 text-amber-500"
                />
              </div>
              <p class="text-[11px] text-slate-500">
                {{ activeDisplayNameForRoom(room) }}
                · {{ room.control_mode }}
              </p>
            </div>

            <div class="flex items-center gap-2">
              <div class="text-right tabular-nums">
                <div class="text-sm font-bold text-slate-900">
                  {{
                    room.actual_temperature !== null
                      ? `${room.actual_temperature.toFixed(1)}°C`
                      : "—"
                  }}
                </div>
                <div class="text-[11px] text-slate-500">
                  Set:
                  {{
                    room.set_point_temperature !== null
                      ? `${room.set_point_temperature.toFixed(1)}°`
                      : "—"
                  }}
                </div>
              </div>
              <ArrowUpRight class="h-4 w-4 text-slate-300 transition group-hover:text-amber-600" />
            </div>
          </div>

          <div
            v-if="room.boost_mode"
            class="mt-2 inline-flex items-center gap-1 rounded-full bg-orange-100 px-2 py-0.5 text-[10px] font-semibold text-orange-800"
          >
            <Flame class="h-3 w-3" />
            Boost Active
          </div>

          <!-- Weekly bars (from cache or lazy-loaded on demand) -->
          <div class="mt-3 space-y-1.5">
            <div
              v-if="loadingRoomIds[room.id] && !activeProfileForRoom(room)"
              class="flex items-center justify-center py-6 text-xs text-slate-400"
            >
              <Loader2 class="mr-1.5 h-3.5 w-3.5 animate-spin" />
              Loading…
            </div>

            <template v-else-if="activeProfileForRoom(room)">
              <div
                v-for="(day, idx) in activeProfileForRoom(room)!.days"
                :key="day.day_name"
                class="flex items-center gap-2"
              >
                <span class="w-6 text-[10px] font-medium text-slate-400">
                  {{ DAY_SHORT[idx] }}
                </span>
                <div
                  :class="[
                    'relative h-2.5 flex-1 overflow-hidden rounded-full border',
                    getThermalStyle(day.base_value).bg,
                    getThermalStyle(day.base_value).border,
                  ]"
                >
                  <div
                    v-for="(p, pIdx) in day.periods"
                    :key="pIdx"
                    :style="{ left: periodLeft(p.starttime), width: periodWidth(p.starttime, p.endtime) }"
                    :class="['absolute top-0 bottom-0', getThermalStyle(p.value).pillBg]"
                    :title="`${p.starttime}–${p.endtime} ${p.value.toFixed(1)}°C`"
                  />
                </div>
                <span class="w-8 text-right text-[10px] text-slate-500 tabular-nums">
                  {{ day.base_value.toFixed(0) }}°
                </span>
              </div>
            </template>

            <div
              v-else
              class="flex items-center justify-between rounded-lg border border-dashed border-slate-200 bg-slate-50/70 px-3 py-3 text-[11px] text-slate-500"
            >
              <span>Schedule not loaded</span>
              <button
                type="button"
                @click.stop="loadSingleRoom(room)"
                class="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2 py-1 text-[11px] font-medium text-slate-700 hover:border-amber-300 hover:bg-amber-50 hover:text-amber-900"
              >
                <Download class="h-3 w-3 text-amber-600" />
                Load
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>
