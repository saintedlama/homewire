<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from "vue";
import {
  AlertCircle,
  AlertTriangle,
  CalendarClock,
  Check,
  CheckCircle2,
  Copy,
  Droplets,
  Fingerprint,
  Flame,
  Gauge,
  LayoutGrid,
  Leaf,
  Loader2,
  Lock,
  LogOut,
  Minus,
  Palmtree,
  Plus,
  RefreshCw,
  RotateCcw,
  Save,
  SlidersHorizontal,
  Sparkles,
} from "lucide-vue-next";
import { api } from "./api";
import CopyRoomsModal from "./components/CopyRoomsModal.vue";
import HolidayModeModal from "./components/HolidayModeModal.vue";
import OverviewMatrix from "./components/OverviewMatrix.vue";
import SignInScreen from "./components/SignInScreen.vue";
import TemplatesModal from "./components/TemplatesModal.vue";
import TimelineWeek from "./components/TimelineWeek.vue";
import type {
  CopyProfileResultItem,
  HeatingProfileDetail,
  HeatingRoom,
  HomeBundle,
  HomeHeatingMode,
  HomeStatus,
  ProfileDay,
} from "./types";
import {
  canUsePasskey,
  clearStoredCredentials,
  enablePasskeyLock,
  getActiveCredentials,
  hasPasskeyVault,
  loadStoredCredentials,
  lockPasskeySession,
  setActiveCredentials,
} from "./utils/credentialsStorage";
import { clampTemp, cloneDays, isDraftDirty, validateDay } from "./utils/schedule";

interface ToastMessage {
  type: "success" | "error";
  text: string;
}

const SETPOINT_DEBOUNCE_MS = 550;

const status = ref<HomeStatus | null>(null);
const booting = ref(true);
const syncing = ref(false);
const signingOut = ref(false);
const enablingPasskey = ref(false);
const passkeyProtected = ref(hasPasskeyVault());
const passkeySupported = canUsePasskey();

const viewMode = ref<"editor" | "overview">("editor");
const rooms = ref<HeatingRoom[]>([]);
const selectedRoomId = ref<string | null>(null);
const selectedProfileIndex = ref<string>("PROFILE_1");

// Browser-memory cache keyed by `${groupId}:${profileIndex}`
const profileCache = ref<Record<string, HeatingProfileDetail>>({});

const savedProfile = ref<HeatingProfileDetail | null>(null);
const draftName = ref("");
const draftDays = ref<ProfileDay[]>([]);
const loadingProfile = ref(false);
const savingProfile = ref(false);
const updatingRoomControl = ref(false);
const updatingHomeMode = ref(false);

const showCopyModal = ref(false);
const showTemplatesModal = ref(false);
const showHolidayModal = ref(false);
const toast = ref<ToastMessage | null>(null);

let toastTimer: number | null = null;
let setpointTimer: number | null = null;
let pendingSetpoint: {
  roomId: string;
  targetTemp: number;
  rollbackTemp: number | null;
} | null = null;

function cacheKey(groupId: string, profileIndex: string): string {
  return `${groupId}:${profileIndex}`;
}

function showToast(type: ToastMessage["type"], text: string) {
  toast.value = { type, text };
  if (toastTimer !== null) {
    window.clearTimeout(toastTimer);
  }
  toastTimer = window.setTimeout(() => {
    toast.value = null;
    toastTimer = null;
  }, 4200);
}

async function flushPendingSetpoint() {
  if (setpointTimer !== null) {
    window.clearTimeout(setpointTimer);
    setpointTimer = null;
  }
  if (!pendingSetpoint) return;
  const { roomId, targetTemp, rollbackTemp } = pendingSetpoint;
  pendingSetpoint = null;
  try {
    await api.setSetpoint(roomId, targetTemp);
  } catch (err) {
    rooms.value = rooms.value.map((r) =>
      r.id === roomId ? { ...r, set_point_temperature: rollbackTemp } : r
    );
    showToast(
      "error",
      err instanceof Error ? err.message : "Failed setting temperature."
    );
  }
}

onUnmounted(() => {
  if (toastTimer !== null) window.clearTimeout(toastTimer);
  void flushPendingSetpoint();
});

const selectedRoom = computed(
  () => rooms.value.find((r) => r.id === selectedRoomId.value) ?? rooms.value[0] ?? null
);

const currentHomeMode = computed<HomeHeatingMode>(() => {
  const absenceType = status.value?.absence_type ?? "NOT_ABSENT";
  if (absenceType === "VACATION") return "HOLIDAY";
  if (absenceType !== "NOT_ABSENT") return "ECO";
  return "AUTOMATIC";
});

const formattedAbsenceEndTime = computed(() => {
  const raw = status.value?.absence_end_time;
  if (!raw) return null;
  const m = /^(\d{4})[-_](\d{2})[-_](\d{2})[T ](\d{2}):(\d{2})/.exec(raw.trim());
  if (!m) return raw;
  return `${m[1]}-${m[2]}-${m[3]} ${m[4]}:${m[5]}`;
});

const heatingProfiles = computed(() => {
  if (!selectedRoom.value) return [];
  const filtered = selectedRoom.value.profiles.filter(
    (p) => !p.is_cooling && p.visible
  );
  return filtered.length > 0 ? filtered : selectedRoom.value.profiles;
});

const dirty = computed(() => {
  if (!savedProfile.value) return false;
  return isDraftDirty(
    savedProfile.value.name,
    draftName.value,
    savedProfile.value.days,
    draftDays.value
  );
});

const validationErrors = computed(() =>
  draftDays.value.map((d) => validateDay(d)).filter((e): e is string => e !== null)
);

async function loadBootstrap(initialBundle?: HomeBundle) {
  booting.value = true;
  passkeyProtected.value = hasPasskeyVault();
  try {
    let creds = getActiveCredentials();
    if (!creds && !passkeyProtected.value) {
      creds = loadStoredCredentials();
      if (creds) {
        setActiveCredentials(creds);
      }
    }

    if (!creds) {
      status.value = {
        authenticated: false,
        connected: false,
        access_point_id: null,
        rest_url: null,
        home_name: null,
        duty_cycle: null,
        carrier_sense: null,
        absence_active: false,
        absence_type: "NOT_ABSENT",
        absence_end_time: null,
        eco_temperature: null,
        last_synced_at: null,
        error: null,
      };
      rooms.value = [];
      profileCache.value = {};
      selectedRoomId.value = null;
      savedProfile.value = null;
      draftDays.value = [];
      return;
    }

    const bundle = initialBundle ?? (await api.getHome());
    status.value = bundle.status;
    if (bundle.status.authenticated) {
      rooms.value = bundle.rooms;
      if (bundle.rooms.length > 0) {
        const first = bundle.rooms[0];
        selectedRoomId.value = first.id;
        selectedProfileIndex.value =
          first.active_profile_index ?? first.profiles[0]?.index ?? "PROFILE_1";
      }
    } else {
      clearStoredCredentials();
      passkeyProtected.value = false;
      rooms.value = [];
      profileCache.value = {};
      selectedRoomId.value = null;
      savedProfile.value = null;
      draftDays.value = [];
    }
  } catch (err) {
    showToast(
      "error",
      err instanceof Error ? err.message : "Failed to connect to local server."
    );
  } finally {
    booting.value = false;
  }
}

onMounted(() => {
  loadBootstrap();
});

async function loadSelectedProfile(forceRefresh = false) {
  if (!status.value?.authenticated || !selectedRoom.value) return;
  const room = selectedRoom.value;
  const idx = selectedProfileIndex.value;
  const key = cacheKey(room.id, idx);

  const cached = profileCache.value[key];
  if (cached && !forceRefresh) {
    savedProfile.value = cached;
    draftName.value = cached.name;
    draftDays.value = cloneDays(cached.days);
    return;
  }

  loadingProfile.value = true;
  try {
    const summary = room.profiles.find((p) => p.index === idx);
    const detail = await api.getProfile(
      room.id,
      idx,
      summary
        ? {
            profile_name: summary.name,
            profile_id: summary.id,
            visible: summary.visible,
            enabled: summary.enabled,
            is_active: summary.is_active,
          }
        : undefined
    );
    profileCache.value = { ...profileCache.value, [key]: detail };
    savedProfile.value = detail;
    draftName.value = detail.name;
    draftDays.value = cloneDays(detail.days);
  } catch (err) {
    savedProfile.value = null;
    draftDays.value = [];
    showToast(
      "error",
      err instanceof Error ? err.message : "Could not load heating profile."
    );
  } finally {
    loadingProfile.value = false;
  }
}

watch(
  [() => status.value?.authenticated, () => selectedRoom.value?.id, selectedProfileIndex],
  ([authed, roomId]) => {
    if (authed && roomId) {
      void loadSelectedProfile(false);
    }
  }
);

function selectRoom(room: HeatingRoom) {
  if (dirty.value && room.id !== selectedRoomId.value) {
    const ok = window.confirm(
      "You have unsaved changes on the current schedule. Discard them and switch rooms?"
    );
    if (!ok) return;
  }
  void flushPendingSetpoint();
  selectedRoomId.value = room.id;
  const preferred =
    room.active_profile_index ?? room.profiles[0]?.index ?? "PROFILE_1";
  selectedProfileIndex.value = preferred;
}

function selectProfileTab(profileIndex: string) {
  if (dirty.value && profileIndex !== selectedProfileIndex.value) {
    const ok = window.confirm(
      "You have unsaved changes on this profile. Discard them and switch profile slots?"
    );
    if (!ok) return;
  }
  selectedProfileIndex.value = profileIndex;
}

async function handleSync() {
  syncing.value = true;
  await flushPendingSetpoint();
  try {
    const bundle = await api.refresh();
    status.value = bundle.status;
    rooms.value = bundle.rooms;
    profileCache.value = {};
    if (!dirty.value && selectedRoom.value) {
      await loadSelectedProfile(true);
    }
    showToast("success", "Synced latest state from Homematic IP Cloud.");
  } catch (err) {
    showToast("error", err instanceof Error ? err.message : "Sync failed.");
  } finally {
    syncing.value = false;
  }
}

async function handleSwitchHomeMode(mode: "AUTOMATIC" | "ECO") {
  if (updatingHomeMode.value) return;
  if (currentHomeMode.value === mode) return;

  updatingHomeMode.value = true;
  await flushPendingSetpoint();
  try {
    const res = await api.setHomeHeatingMode({
      mode,
      current_absence_type: status.value?.absence_type,
    });
    if (res.status) status.value = res.status;
    if (res.rooms) rooms.value = res.rooms;
    showToast(
      "success",
      mode === "AUTOMATIC"
        ? "All rooms switched to Automatic mode."
        : "All rooms switched to Eco mode."
    );
  } catch (err) {
    showToast(
      "error",
      err instanceof Error ? err.message : "Failed changing heating mode."
    );
  } finally {
    updatingHomeMode.value = false;
  }
}

async function handleConfirmHoliday(payload: { end_time: string; temperature: number }) {
  if (updatingHomeMode.value) return;
  updatingHomeMode.value = true;
  await flushPendingSetpoint();
  try {
    const res = await api.setHomeHeatingMode({
      mode: "HOLIDAY",
      current_absence_type: status.value?.absence_type,
      end_time: payload.end_time,
      temperature: payload.temperature,
    });
    if (res.status) status.value = res.status;
    if (res.rooms) rooms.value = res.rooms;
    showHolidayModal.value = false;
    showToast(
      "success",
      `Holiday mode active across all rooms (${payload.temperature.toFixed(1)}°C).`
    );
  } catch (err) {
    showToast(
      "error",
      err instanceof Error ? err.message : "Failed activating Holiday mode."
    );
  } finally {
    updatingHomeMode.value = false;
  }
}

async function handleDeactivateHoliday() {
  showHolidayModal.value = false;
  await handleSwitchHomeMode("AUTOMATIC");
}

async function handleEnablePasskey() {
  const creds = getActiveCredentials();
  if (!creds) return;
  enablingPasskey.value = true;
  try {
    await enablePasskeyLock(creds);
    passkeyProtected.value = true;
    showToast(
      "success",
      "Passkey Lock enabled — credentials encrypted in browser localStorage."
    );
  } catch (err) {
    showToast(
      "error",
      err instanceof Error ? err.message : "Could not enable Passkey Lock."
    );
  } finally {
    enablingPasskey.value = false;
  }
}

async function handleSignOut() {
  const locking = passkeyProtected.value;
  if (dirty.value) {
    const ok = window.confirm(
      locking
        ? "You have unsaved schedule changes. Lock session anyway?"
        : "You have unsaved schedule changes. Sign out anyway?"
    );
    if (!ok) return;
  }
  signingOut.value = true;
  await flushPendingSetpoint();
  try {
    if (locking) {
      lockPasskeySession();
    } else {
      clearStoredCredentials();
    }
    const st = await api.signOut();
    status.value = st;
    rooms.value = [];
    profileCache.value = {};
    selectedRoomId.value = null;
    savedProfile.value = null;
    draftDays.value = [];
    draftName.value = "";
  } catch (err) {
    showToast(
      "error",
      err instanceof Error ? err.message : locking ? "Lock failed." : "Sign out failed."
    );
  } finally {
    signingOut.value = false;
  }
}

function updateRoomInList(updated: HeatingRoom) {
  rooms.value = rooms.value.map((r) => (r.id === updated.id ? updated : r));
}

async function saveDraft(): Promise<boolean> {
  if (!selectedRoom.value || !savedProfile.value) return false;
  if (validationErrors.value.length > 0) {
    showToast("error", validationErrors.value[0]);
    return false;
  }
  const room = selectedRoom.value;
  const idx = selectedProfileIndex.value;
  savingProfile.value = true;
  try {
    const updated = await api.updateProfile(room.id, idx, {
      name: draftName.value.trim(),
      days: draftDays.value,
      profile_meta: {
        id: savedProfile.value.id,
        home_id: savedProfile.value.home_id,
        profile_type: savedProfile.value.profile_type,
        visible: savedProfile.value.visible,
        enabled: savedProfile.value.enabled,
        is_active: savedProfile.value.is_active,
      },
    });
    profileCache.value = {
      ...profileCache.value,
      [cacheKey(room.id, idx)]: updated,
    };
    savedProfile.value = updated;
    draftName.value = updated.name;
    draftDays.value = cloneDays(updated.days);
    updateRoomInList({
      ...room,
      profiles: room.profiles.map((p) =>
        p.index === idx
          ? { ...p, name: updated.name, display_name: updated.display_name }
          : p
      ),
    });
    showToast(
      "success",
      `Saved ${updated.display_name} for ${room.label}.`
    );
    return true;
  } catch (err) {
    showToast(
      "error",
      err instanceof Error ? err.message : "Failed to save profile."
    );
    return false;
  } finally {
    savingProfile.value = false;
  }
}

function discardDraft() {
  if (!savedProfile.value) return;
  draftName.value = savedProfile.value.name;
  draftDays.value = cloneDays(savedProfile.value.days);
}

async function handleControlMode(mode: "AUTOMATIC" | "MANUAL") {
  if (!selectedRoom.value) return;
  const room = selectedRoom.value;
  const prevMode = room.control_mode;
  if (prevMode === mode) return;

  updateRoomInList({ ...room, control_mode: mode });
  updatingRoomControl.value = true;
  try {
    await api.setControlMode(room.id, mode);
    showToast("success", `${room.label} switched to ${mode}.`);
  } catch (err) {
    updateRoomInList({ ...room, control_mode: prevMode });
    showToast(
      "error",
      err instanceof Error ? err.message : "Failed changing room mode."
    );
  } finally {
    updatingRoomControl.value = false;
  }
}

async function handleActivateProfile(profileIndex: string) {
  if (!selectedRoom.value) return;
  const room = selectedRoom.value;
  const prevActive = room.active_profile_index;

  updateRoomInList({
    ...room,
    active_profile_index: profileIndex,
    profiles: room.profiles.map((p) => ({
      ...p,
      is_active: p.index === profileIndex,
    })),
  });
  if (savedProfile.value) {
    savedProfile.value = {
      ...savedProfile.value,
      is_active: savedProfile.value.index === profileIndex,
    };
  }

  updatingRoomControl.value = true;
  try {
    await api.setActiveProfile(room.id, profileIndex);
    const nextCache = { ...profileCache.value };
    for (const p of room.profiles) {
      const k = cacheKey(room.id, p.index);
      if (nextCache[k]) {
        nextCache[k] = { ...nextCache[k], is_active: p.index === profileIndex };
      }
    }
    profileCache.value = nextCache;
    showToast("success", `Activated ${profileIndex} in ${room.label}.`);
  } catch (err) {
    updateRoomInList({
      ...room,
      active_profile_index: prevActive,
      profiles: room.profiles.map((p) => ({
        ...p,
        is_active: p.index === prevActive,
      })),
    });
    if (savedProfile.value) {
      savedProfile.value = {
        ...savedProfile.value,
        is_active: savedProfile.value.index === prevActive,
      };
    }
    showToast(
      "error",
      err instanceof Error ? err.message : "Failed activating profile."
    );
  } finally {
    updatingRoomControl.value = false;
  }
}

function handleStepSetpoint(delta: number) {
  if (!selectedRoom.value) return;
  const room = selectedRoom.value;
  const current = room.set_point_temperature ?? 20.0;
  const next = clampTemp(
    current + delta,
    room.min_temperature,
    room.max_temperature
  );
  if (next === room.set_point_temperature) return;

  if (pendingSetpoint && pendingSetpoint.roomId !== room.id) {
    void flushPendingSetpoint();
  }

  const rollbackTemp =
    pendingSetpoint && pendingSetpoint.roomId === room.id
      ? pendingSetpoint.rollbackTemp
      : room.set_point_temperature;

  updateRoomInList({ ...room, set_point_temperature: next });
  pendingSetpoint = { roomId: room.id, targetTemp: next, rollbackTemp };

  if (setpointTimer !== null) {
    window.clearTimeout(setpointTimer);
  }
  setpointTimer = window.setTimeout(() => {
    void flushPendingSetpoint();
  }, SETPOINT_DEBOUNCE_MS);
}

async function handleToggleBoost() {
  if (!selectedRoom.value) return;
  const room = selectedRoom.value;
  const prevBoost = room.boost_mode;
  const nextBoost = !prevBoost;

  updateRoomInList({ ...room, boost_mode: nextBoost });
  updatingRoomControl.value = true;
  try {
    await api.setBoost(room.id, nextBoost);
    showToast(
      "success",
      nextBoost
        ? `Boost enabled in ${room.label}.`
        : `Boost turned off in ${room.label}.`
    );
  } catch (err) {
    updateRoomInList({ ...room, boost_mode: prevBoost });
    showToast(
      "error",
      err instanceof Error ? err.message : "Failed toggling boost."
    );
  } finally {
    updatingRoomControl.value = false;
  }
}

function handleApplyTemplate(days: ProfileDay[], templateName: string) {
  draftDays.value = cloneDays(days);
  showTemplatesModal.value = false;
  showToast(
    "success",
    `Loaded "${templateName}" into draft. Click Save to Access Point to apply.`
  );
}

function handleOverviewProfilesLoaded(loaded: Record<string, HeatingProfileDetail>) {
  profileCache.value = { ...profileCache.value, ...loaded };
}

function handleCopyCompleted(
  results: CopyProfileResultItem[],
  meta: { copyName: boolean; copiedName: string; activateOnTarget: boolean }
) {
  const nextCache = { ...profileCache.value };
  const succeededTargets = new Map<string, string>();
  for (const item of results) {
    if (item.success) {
      delete nextCache[cacheKey(item.group_id, item.profile_index)];
      succeededTargets.set(item.group_id, item.profile_index);
    }
  }
  profileCache.value = nextCache;

  rooms.value = rooms.value.map((r) => {
    const targetIdx = succeededTargets.get(r.id);
    if (!targetIdx) return r;
    const nextActive = meta.activateOnTarget ? targetIdx : r.active_profile_index;
    return {
      ...r,
      active_profile_index: nextActive,
      profiles: r.profiles.map((p) => {
        const updatedName =
          meta.copyName && p.index === targetIdx ? meta.copiedName : p.name;
        const displayName =
          meta.copyName && p.index === targetIdx
            ? (meta.copiedName.trim() || p.index)
            : p.display_name;
        return {
          ...p,
          name: updatedName,
          display_name: displayName,
          is_active: meta.activateOnTarget ? p.index === targetIdx : p.is_active,
        };
      }),
    };
  });

  const succeeded = results.filter((r) => r.success).length;
  showToast(
    succeeded === results.length ? "success" : "error",
    `Copied schedule to ${succeeded}/${results.length} rooms.`
  );
}

function handleSelectRoomFromOverview(roomId: string) {
  const target = rooms.value.find((r) => r.id === roomId);
  if (target) {
    selectedRoomId.value = target.id;
    selectedProfileIndex.value =
      target.active_profile_index ?? target.profiles[0]?.index ?? "PROFILE_1";
  }
  viewMode.value = "editor";
}
</script>

<template>
  <!-- Initial Boot Loader -->
  <div
    v-if="booting"
    class="flex min-h-screen items-center justify-center bg-[#f5f4f0] text-slate-600"
  >
    <div class="flex items-center gap-2.5 rounded-xl border border-slate-200 bg-white px-5 py-3.5 text-xs font-medium shadow-xs">
      <Loader2 class="h-4 w-4 animate-spin text-amber-600" />
      Checking Access Point connection…
    </div>
  </div>

  <!-- Sign-In / Passkey Unlock Screen whenever not authenticated -->
  <SignInScreen
    v-else-if="!status?.authenticated"
    :status="status"
    @signed-in="(bundle) => loadBootstrap(bundle)"
  />

  <!-- Main Workspace -->
  <div v-else class="flex min-h-screen flex-col bg-[#f5f4f0] text-slate-900">
    <!-- Top Header -->
    <header class="sticky top-0 z-30 border-b border-slate-200/90 bg-white/95 backdrop-blur-sm">
      <div class="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-3 px-4 py-2.5 sm:px-6">
        <div class="flex items-center gap-3">
          <div class="flex h-9 w-9 items-center justify-center rounded-xl bg-gradient-to-br from-amber-500 to-orange-600 text-white shadow-2xs">
            <Flame class="h-5 w-5" />
          </div>
          <div>
            <div class="flex items-center gap-2">
              <h1 class="text-sm font-bold tracking-tight text-slate-900">
                Homewire
              </h1>
              <span class="rounded-full bg-emerald-100 px-2 py-0.5 text-[10px] font-semibold text-emerald-800">
                {{ status.home_name || "Homematic IP" }}
              </span>
            </div>
            <div class="flex items-center gap-2 text-[11px] text-slate-500 tabular-nums">
              <span class="font-mono">{{ status.access_point_id }}</span>
              <span v-if="status.duty_cycle !== null">
                · Duty {{ status.duty_cycle }}%
              </span>
            </div>
          </div>
        </div>

        <div class="flex flex-wrap items-center gap-2">
          <!-- View Switcher -->
          <div class="flex rounded-xl border border-slate-200 bg-slate-100/70 p-0.5 text-xs">
            <button
              type="button"
              @click="viewMode = 'editor'"
              :class="[
                'inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 font-medium transition',
                viewMode === 'editor'
                  ? 'bg-white text-slate-900 shadow-2xs'
                  : 'text-slate-600 hover:text-slate-900',
              ]"
            >
              <SlidersHorizontal class="h-3.5 w-3.5" />
              Schedule Editor
            </button>
            <button
              type="button"
              @click="viewMode = 'overview'"
              :class="[
                'inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 font-medium transition',
                viewMode === 'overview'
                  ? 'bg-white text-slate-900 shadow-2xs'
                  : 'text-slate-600 hover:text-slate-900',
              ]"
            >
              <LayoutGrid class="h-3.5 w-3.5" />
              All Rooms
            </button>
          </div>

          <button
            type="button"
            :disabled="syncing"
            @click="handleSync"
            title="Refresh latest temperatures & schedules from Homematic IP"
            class="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
          >
            <RefreshCw :class="['h-3.5 w-3.5', syncing ? 'animate-spin' : '']" />
            Sync
          </button>

          <button
            v-if="!passkeyProtected && passkeySupported"
            type="button"
            :disabled="enablingPasskey"
            @click="handleEnablePasskey"
            title="Encrypt credentials in localStorage with a Passkey (Windows Hello / Touch ID / Security Key)"
            class="inline-flex items-center gap-1.5 rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-1.5 text-xs font-medium text-emerald-800 hover:bg-emerald-100 disabled:opacity-50"
          >
            <Loader2 v-if="enablingPasskey" class="h-3.5 w-3.5 animate-spin" />
            <Fingerprint v-else class="h-3.5 w-3.5" />
            Enable Passkey
          </button>

          <button
            type="button"
            :disabled="signingOut"
            @click="handleSignOut"
            :title="
              passkeyProtected
                ? 'Lock session (keep Passkey-protected credentials in browser)'
                : 'Sign out & clear credentials from browser localStorage'
            "
            :class="[
              'inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-600 disabled:opacity-50',
              passkeyProtected
                ? 'hover:border-amber-200 hover:bg-amber-50 hover:text-amber-800'
                : 'hover:border-rose-200 hover:bg-rose-50 hover:text-rose-700',
            ]"
          >
            <Lock v-if="passkeyProtected" class="h-3.5 w-3.5" />
            <LogOut v-else class="h-3.5 w-3.5" />
            {{ passkeyProtected ? "Lock" : "Sign Out" }}
          </button>
        </div>
      </div>
    </header>

    <!-- All-Rooms Heating Mode Bar (Automatic / Eco / Holiday applies to all rooms) -->
    <div class="mx-auto mt-4 w-full max-w-7xl px-4 sm:px-6">
      <div
        :class="[
          'flex flex-wrap items-center justify-between gap-3 rounded-xl border px-4 py-2.5 text-xs shadow-xs transition',
          currentHomeMode === 'HOLIDAY'
            ? 'border-amber-200 bg-amber-50/90 text-amber-950'
            : currentHomeMode === 'ECO'
              ? 'border-sky-200 bg-sky-50/90 text-sky-950'
              : 'border-slate-200/90 bg-white text-slate-700',
        ]"
      >
        <div class="flex flex-wrap items-center gap-3">
          <span class="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
            All Rooms Mode
          </span>

          <div
            role="group"
            aria-label="All rooms heating mode"
            class="inline-flex items-center rounded-lg border border-slate-200/90 bg-slate-100/80 p-0.5 text-xs"
          >
            <button
              type="button"
              :disabled="updatingHomeMode"
              @click="handleSwitchHomeMode('AUTOMATIC')"
              title="Resume normal weekly heating schedules across all rooms"
              :class="[
                'inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 font-medium transition disabled:opacity-50',
                currentHomeMode === 'AUTOMATIC'
                  ? 'bg-white text-slate-900 shadow-2xs'
                  : 'text-slate-600 hover:text-slate-900',
              ]"
            >
              <CalendarClock class="h-3.5 w-3.5 text-emerald-600" />
              Automatic
            </button>
            <button
              type="button"
              :disabled="updatingHomeMode"
              @click="handleSwitchHomeMode('ECO')"
              :title="
                status.eco_temperature !== null
                  ? `Switch all rooms to Eco (${status.eco_temperature.toFixed(1)}°C)`
                  : 'Switch all rooms to Eco mode'
              "
              :class="[
                'inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 font-medium transition disabled:opacity-50',
                currentHomeMode === 'ECO'
                  ? 'bg-sky-600 text-white shadow-2xs'
                  : 'text-slate-600 hover:text-slate-900',
              ]"
            >
              <Leaf class="h-3.5 w-3.5" />
              Eco
            </button>
            <button
              type="button"
              :disabled="updatingHomeMode"
              @click="showHolidayModal = true"
              title="Set Holiday return date & temperature across all rooms"
              :class="[
                'inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 font-medium transition disabled:opacity-50',
                currentHomeMode === 'HOLIDAY'
                  ? 'bg-amber-600 text-white shadow-2xs'
                  : 'text-slate-600 hover:text-slate-900',
              ]"
            >
              <Palmtree class="h-3.5 w-3.5" />
              Holiday
            </button>
          </div>
        </div>

        <div class="flex flex-wrap items-center gap-2">
          <span v-if="currentHomeMode === 'HOLIDAY'" class="text-xs">
            All rooms paused until
            <strong>{{ formattedAbsenceEndTime ?? "scheduled return" }}</strong>
          </span>
          <span v-else-if="currentHomeMode === 'ECO'" class="text-xs">
            All rooms held at Eco
            <strong v-if="status.eco_temperature !== null">
              ({{ status.eco_temperature.toFixed(1) }}°C)
            </strong>
            <template v-if="formattedAbsenceEndTime">
              until {{ formattedAbsenceEndTime }}
            </template>
          </span>
          <span v-else class="text-xs text-slate-500">
            All rooms follow their active weekly schedules
          </span>

          <button
            v-if="currentHomeMode === 'HOLIDAY'"
            type="button"
            :disabled="updatingHomeMode"
            @click="showHolidayModal = true"
            class="rounded-lg border border-amber-300 bg-white px-2.5 py-1 text-xs font-medium text-amber-900 hover:bg-amber-100/70"
          >
            Edit Holiday…
          </button>
        </div>
      </div>
    </div>

    <!-- Status Warning Banner if cloud error occurred -->
    <div
      v-if="status.error"
      class="mx-auto mt-3 w-full max-w-7xl px-4 sm:px-6"
    >
      <div class="flex items-center gap-2 rounded-xl border border-amber-200 bg-amber-50 px-4 py-2.5 text-xs text-amber-900">
        <AlertCircle class="h-4 w-4 shrink-0 text-amber-600" />
        <span>{{ status.error }}</span>
      </div>
    </div>

    <!-- Main Body -->
    <main class="mx-auto w-full max-w-7xl flex-1 px-4 py-5 pb-24 sm:px-6">
      <OverviewMatrix
        v-if="viewMode === 'overview'"
        :rooms="rooms"
        :profile-cache="profileCache"
        @select-room="handleSelectRoomFromOverview"
        @profiles-loaded="handleOverviewProfilesLoaded"
      />

      <div v-else class="grid grid-cols-1 gap-5 lg:grid-cols-[260px_1fr]">
        <!-- Left Sidebar: Rooms + Bulk Tools -->
        <aside class="space-y-4">
          <div class="rounded-xl border border-slate-200/90 bg-white p-3 shadow-xs">
            <div class="mb-2 flex items-center justify-between px-1">
              <h2 class="text-xs font-semibold uppercase tracking-wider text-slate-400">
                Rooms ({{ rooms.length }})
              </h2>
            </div>

            <div
              v-if="rooms.length === 0"
              class="rounded-lg border border-dashed border-slate-200 p-4 text-center text-xs text-slate-500"
            >
              No heating rooms found.
            </div>

            <div v-else class="space-y-1">
              <button
                v-for="room in rooms"
                :key="room.id"
                type="button"
                @click="selectRoom(room)"
                :class="[
                  'flex w-full items-center justify-between rounded-lg px-2.5 py-2 text-left text-xs transition',
                  selectedRoom?.id === room.id
                    ? 'bg-slate-900 text-white shadow-2xs'
                    : 'text-slate-700 hover:bg-slate-100',
                ]"
              >
                <div class="min-w-0 pr-2">
                  <div class="flex items-center gap-1.5">
                    <span class="truncate font-semibold">{{ room.label }}</span>
                    <AlertTriangle
                      v-if="room.low_bat || room.unreach"
                      :class="[
                        'h-3 w-3 shrink-0',
                        selectedRoom?.id === room.id ? 'text-amber-300' : 'text-amber-500',
                      ]"
                    />
                  </div>
                  <div
                    :class="[
                      'mt-0.5 flex items-center gap-1.5 text-[11px] tabular-nums',
                      selectedRoom?.id === room.id ? 'text-slate-300' : 'text-slate-500',
                    ]"
                  >
                    <span>{{ room.control_mode }}</span>
                    <span v-if="room.boost_mode" class="font-semibold text-orange-400">
                      · BOOST
                    </span>
                  </div>
                </div>

                <div class="text-right tabular-nums">
                  <div class="text-xs font-bold">
                    {{
                      room.actual_temperature !== null
                        ? `${room.actual_temperature.toFixed(1)}°`
                        : "—"
                    }}
                  </div>
                  <div
                    :class="[
                      'text-[10px]',
                      selectedRoom?.id === room.id ? 'text-slate-300' : 'text-slate-400',
                    ]"
                  >
                    →
                    {{
                      room.set_point_temperature !== null
                        ? `${room.set_point_temperature.toFixed(1)}°`
                        : "—"
                    }}
                  </div>
                </div>
              </button>
            </div>
          </div>

          <!-- Bulk Actions Card -->
          <div
            v-if="selectedRoom"
            class="rounded-xl border border-slate-200/90 bg-white p-3 shadow-xs"
          >
            <h2 class="mb-2 px-1 text-xs font-semibold uppercase tracking-wider text-slate-400">
              Speed Tools
            </h2>
            <div class="space-y-1.5">
              <button
                type="button"
                @click="showTemplatesModal = true"
                class="flex w-full items-center gap-2 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs font-medium text-slate-800 hover:border-amber-300 hover:bg-amber-50"
              >
                <Sparkles class="h-3.5 w-3.5 text-amber-600" />
                Apply / Save Template…
              </button>
              <button
                type="button"
                @click="showCopyModal = true"
                class="flex w-full items-center gap-2 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs font-medium text-slate-800 hover:border-amber-300 hover:bg-amber-50"
              >
                <Copy class="h-3.5 w-3.5 text-amber-600" />
                Copy to Other Rooms…
              </button>
            </div>
          </div>
        </aside>

        <!-- Right Main Panel -->
        <section v-if="selectedRoom" class="min-w-0 space-y-4">
          <!-- Room Header & Live Quick Controls -->
          <div class="rounded-xl border border-slate-200/90 bg-white p-4 shadow-xs">
            <div class="flex flex-wrap items-start justify-between gap-4">
              <div>
                <div class="flex flex-wrap items-center gap-2">
                  <h2 class="text-lg font-bold tracking-tight text-slate-900">
                    {{ selectedRoom.label }}
                  </h2>
                  <span
                    v-if="currentHomeMode === 'ECO'"
                    class="rounded-full bg-sky-100 px-2 py-0.5 text-[11px] font-semibold text-sky-800"
                  >
                    Eco (All Rooms)
                  </span>
                  <span
                    v-else-if="currentHomeMode === 'HOLIDAY'"
                    class="rounded-full bg-amber-100 px-2 py-0.5 text-[11px] font-semibold text-amber-900"
                  >
                    Holiday (All Rooms)
                  </span>
                  <span
                    v-if="selectedRoom.window_state === 'OPEN'"
                    class="rounded-full bg-sky-100 px-2 py-0.5 text-[11px] font-semibold text-sky-800"
                  >
                    Window Open
                  </span>
                  <span
                    v-if="selectedRoom.low_bat"
                    class="rounded-full bg-rose-100 px-2 py-0.5 text-[11px] font-semibold text-rose-800"
                  >
                    Low Battery
                  </span>
                </div>

                <div class="mt-1 flex flex-wrap items-center gap-3 text-xs text-slate-500 tabular-nums">
                  <span>
                    Actual:
                    <strong class="text-slate-800">
                      {{
                        selectedRoom.actual_temperature !== null
                          ? `${selectedRoom.actual_temperature.toFixed(1)}°C`
                          : "—"
                      }}
                    </strong>
                  </span>
                  <span v-if="selectedRoom.humidity !== null" class="inline-flex items-center gap-1">
                    <Droplets class="h-3.5 w-3.5 text-sky-500" />
                    {{ selectedRoom.humidity }}%
                  </span>
                  <span v-if="selectedRoom.valve_position !== null" class="inline-flex items-center gap-1">
                    <Gauge class="h-3.5 w-3.5 text-amber-600" />
                    Valve {{ Math.round(selectedRoom.valve_position * 100) }}%
                  </span>
                </div>
              </div>

              <!-- Quick Telemetry Controls -->
              <div class="flex flex-wrap items-center gap-2">
                <!-- Room Schedule Override (Auto vs Manual only; Eco & Holiday are for all rooms) -->
                <div
                  role="group"
                  aria-label="Room schedule override"
                  class="inline-flex rounded-lg border border-slate-200 bg-slate-50 p-0.5 text-xs"
                >
                  <button
                    v-for="mode in (['AUTOMATIC', 'MANUAL'] as const)"
                    :key="mode"
                    type="button"
                    :disabled="updatingRoomControl"
                    @click="handleControlMode(mode)"
                    :title="
                      mode === 'AUTOMATIC'
                        ? 'Follow this room’s weekly schedule'
                        : 'Hold this room at a manual temperature'
                    "
                    :class="[
                      'rounded-md px-2.5 py-1 font-medium transition',
                      selectedRoom.control_mode === mode
                        ? 'bg-white text-slate-900 shadow-2xs'
                        : 'text-slate-500 hover:text-slate-800',
                    ]"
                  >
                    {{ mode === "AUTOMATIC" ? "Auto" : "Manual" }}
                  </button>
                </div>

                <!-- Target Setpoint Stepper (debounced) -->
                <div class="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2 py-1 text-xs">
                  <button
                    type="button"
                    @click="handleStepSetpoint(-0.5)"
                    aria-label="Decrease setpoint temperature"
                    class="rounded p-0.5 text-slate-600 hover:bg-slate-100"
                  >
                    <Minus class="h-3.5 w-3.5" />
                  </button>
                  <span class="min-w-[44px] text-center font-bold text-slate-900 tabular-nums">
                    {{
                      selectedRoom.set_point_temperature !== null
                        ? `${selectedRoom.set_point_temperature.toFixed(1)}°`
                        : "—"
                    }}
                  </span>
                  <button
                    type="button"
                    @click="handleStepSetpoint(0.5)"
                    aria-label="Increase setpoint temperature"
                    class="rounded p-0.5 text-slate-600 hover:bg-slate-100"
                  >
                    <Plus class="h-3.5 w-3.5" />
                  </button>
                </div>

                <!-- Boost Toggle -->
                <button
                  type="button"
                  :disabled="updatingRoomControl"
                  @click="handleToggleBoost"
                  :class="[
                    'inline-flex items-center gap-1 rounded-lg border px-2.5 py-1.5 text-xs font-semibold transition',
                    selectedRoom.boost_mode
                      ? 'border-orange-400 bg-orange-500 text-white hover:bg-orange-600'
                      : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50',
                  ]"
                >
                  <Flame class="h-3.5 w-3.5" />
                  Boost
                </button>
              </div>
            </div>

            <!-- Profile Slot Tabs + Name Input -->
            <div class="mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-slate-100 pt-3">
              <div class="flex flex-wrap items-center gap-1.5">
                <button
                  v-for="prof in heatingProfiles"
                  :key="prof.index"
                  type="button"
                  @click="selectProfileTab(prof.index)"
                  :class="[
                    'inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium transition',
                    selectedProfileIndex === prof.index
                      ? 'border-amber-400 bg-amber-50 text-amber-950'
                      : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50',
                  ]"
                >
                  <span
                    v-if="prof.is_active"
                    class="h-2 w-2 rounded-full bg-emerald-500"
                    title="Currently active profile"
                  />
                  <span>{{ prof.display_name }}</span>
                </button>
              </div>

              <div class="flex flex-wrap items-center gap-2">
                <input
                  v-model="draftName"
                  type="text"
                  placeholder="Profile name…"
                  aria-label="Profile name"
                  class="w-44 rounded-lg border border-slate-200 bg-slate-50/70 px-2.5 py-1.5 text-xs text-slate-900 focus:border-amber-500 focus:bg-white focus:outline-none"
                />

                <button
                  v-if="savedProfile && !savedProfile.is_active"
                  type="button"
                  :disabled="updatingRoomControl"
                  @click="handleActivateProfile(selectedProfileIndex)"
                  class="inline-flex items-center gap-1 rounded-lg border border-emerald-300 bg-emerald-50 px-2.5 py-1.5 text-xs font-semibold text-emerald-800 hover:bg-emerald-100"
                >
                  <Check class="h-3.5 w-3.5" />
                  Set Active
                </button>
              </div>
            </div>
          </div>

          <!-- Profile Timeline Editor -->
          <div
            v-if="loadingProfile"
            class="flex items-center justify-center rounded-xl border border-slate-200 bg-white py-16 text-xs text-slate-500"
          >
            <Loader2 class="mr-2 h-4 w-4 animate-spin text-amber-600" />
            Loading weekly schedule…
          </div>

          <TimelineWeek
            v-else-if="draftDays.length === 7"
            :days="draftDays"
            :min-temp="selectedRoom.min_temperature"
            :max-temp="selectedRoom.max_temperature"
            @change-days="(next) => (draftDays = next)"
          />
        </section>

        <section
          v-else
          class="flex items-center justify-center rounded-xl border border-dashed border-slate-300 bg-white py-20 text-xs text-slate-500"
        >
          Select or pair a Homematic IP Access Point with heating rooms to get started.
        </section>
      </div>
    </main>

    <!-- Sticky Unsaved Changes Bar -->
    <div
      v-if="dirty && viewMode === 'editor'"
      class="fixed right-0 bottom-0 left-0 z-40 border-t border-amber-200 bg-amber-50/95 px-4 py-3 shadow-lg backdrop-blur-sm"
    >
      <div class="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-3">
        <div class="flex items-center gap-2 text-xs font-medium text-amber-950">
          <AlertCircle class="h-4 w-4 shrink-0 text-amber-600" />
          <span v-if="validationErrors.length > 0" class="text-rose-700">
            {{ validationErrors[0] }}
          </span>
          <span v-else>
            Unsaved changes to <strong>{{ selectedRoom?.label }}</strong> ·
            {{ savedProfile?.display_name }}
          </span>
        </div>
        <div class="flex items-center gap-2">
          <button
            type="button"
            :disabled="savingProfile"
            @click="discardDraft"
            class="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
          >
            <RotateCcw class="h-3.5 w-3.5" />
            Discard
          </button>
          <button
            type="button"
            :disabled="savingProfile || validationErrors.length > 0"
            @click="saveDraft"
            class="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-4 py-1.5 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-40"
          >
            <Loader2 v-if="savingProfile" class="h-3.5 w-3.5 animate-spin" />
            <Save v-else class="h-3.5 w-3.5" />
            Save to Access Point
          </button>
        </div>
      </div>
    </div>

    <!-- Toast Notification -->
    <div
      v-if="toast"
      class="fixed right-4 bottom-20 z-50 flex max-w-sm items-center gap-2 rounded-xl border px-4 py-2.5 text-xs font-medium shadow-lg"
      :class="
        toast.type === 'success'
          ? 'border-emerald-200 bg-emerald-950 text-emerald-50'
          : 'border-rose-300 bg-rose-950 text-rose-50'
      "
    >
      <CheckCircle2 v-if="toast.type === 'success'" class="h-4 w-4 shrink-0 text-emerald-400" />
      <AlertCircle v-else class="h-4 w-4 shrink-0 text-rose-400" />
      <span>{{ toast.text }}</span>
    </div>

    <!-- Modals -->
    <HolidayModeModal
      v-if="showHolidayModal"
      :current-end-time="status.absence_end_time"
      :eco-temperature="status.eco_temperature"
      :is-holiday-active="currentHomeMode === 'HOLIDAY'"
      :saving="updatingHomeMode"
      @close="showHolidayModal = false"
      @confirm="handleConfirmHoliday"
      @deactivate="handleDeactivateHoliday"
    />

    <CopyRoomsModal
      v-if="showCopyModal && selectedRoom"
      :rooms="rooms"
      :source-room="selectedRoom"
      :source-profile-index="selectedProfileIndex"
      :source-profile-name="savedProfile?.display_name ?? selectedProfileIndex"
      :source-raw-name="savedProfile?.name ?? ''"
      :source-days="savedProfile?.days"
      :is-dirty="dirty"
      :save-before-copy="saveDraft"
      @close="showCopyModal = false"
      @completed="handleCopyCompleted"
    />

    <TemplatesModal
      v-if="showTemplatesModal && draftDays.length === 7"
      :current-days="draftDays"
      :current-profile-name="savedProfile?.display_name ?? selectedProfileIndex"
      @close="showTemplatesModal = false"
      @apply="handleApplyTemplate"
    />
  </div>
</template>
