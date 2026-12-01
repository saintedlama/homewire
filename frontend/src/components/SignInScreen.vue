<script setup lang="ts">
import { onUnmounted, ref, watch } from "vue";
import {
  AlertCircle,
  ArrowRight,
  ExternalLink,
  Fingerprint,
  Flame,
  KeyRound,
  Loader2,
  Radio,
  ShieldCheck,
  Trash2,
} from "lucide-vue-next";
import { api } from "../api";
import type { HomeBundle, HomeStatus, PairingStatusResponse } from "../types";
import {
  canUsePasskey,
  clearStoredCredentials,
  enablePasskeyLock,
  getLocalhostUrl,
  getPasskeyVaultHint,
  isIpHostname,
  isWebAuthnSupported,
  saveStoredCredentials,
  unlockPasskeyVault,
} from "../utils/credentialsStorage";

const props = defineProps<{
  status: HomeStatus | null;
}>();

const emit = defineEmits<{
  signedIn: [initialBundle?: HomeBundle];
}>();

const tab = ref<"pair" | "token">("pair");

const passkeyHint = ref(getPasskeyVaultHint());
const passkeySupported = canUsePasskey();
const onIpHost = isIpHostname();
const webAuthnBrowserOk = isWebAuthnSupported();
const localhostUrl = getLocalhostUrl();

const sgtin = ref("");
const pin = ref("");
const deviceName = ref("homewire");
const session = ref<PairingStatusResponse | null>(null);

const tokenSgtin = ref("");
const authToken = ref("");
const usePasskeyOnToken = ref(false);

const loading = ref(false);
const error = ref<string | null>(props.status?.error ?? null);
const errorScope = ref<"unlock" | "pair" | "token">(
  passkeyHint.value ? "unlock" : "pair"
);

let pollTimer: number | null = null;

function stopPolling() {
  if (pollTimer !== null) {
    window.clearInterval(pollTimer);
    pollTimer = null;
  }
}

watch(
  () => session.value?.status,
  (nextStatus) => {
    stopPolling();
    if (nextStatus !== "waiting_for_button" || !session.value) return;
    const sessionId = session.value.session_id;
    pollTimer = window.setInterval(async () => {
      try {
        const next = await api.checkPairing(sessionId);
        session.value = next;
        if (next.status === "completed") {
          stopPolling();
          if (!next.credentials) {
            errorScope.value = "pair";
            error.value = "Pairing completed without credentials.";
            return;
          }
          saveStoredCredentials(next.credentials);
          emit("signedIn");
        }
      } catch (err) {
        errorScope.value = "pair";
        error.value =
          err instanceof Error ? err.message : "Failed checking pairing status";
        stopPolling();
      }
    }, 3500);
  }
);

onUnmounted(stopPolling);

async function handlePasskeyUnlock() {
  loading.value = true;
  error.value = null;
  errorScope.value = "unlock";
  try {
    await unlockPasskeyVault();
    const bundle = await api.getHome();
    if (!bundle.status.authenticated) {
      error.value =
        bundle.status.error || "Saved credentials were rejected by Homematic IP Cloud.";
      return;
    }
    emit("signedIn", bundle);
  } catch (err) {
    error.value =
      err instanceof Error ? err.message : "Passkey unlock failed.";
  } finally {
    loading.value = false;
  }
}

function handleForgetPasskey() {
  const ok = window.confirm(
    "Remove the Passkey-encrypted credentials from this browser? You will need to pair again or re-enter your AuthToken."
  );
  if (!ok) return;
  clearStoredCredentials();
  passkeyHint.value = null;
  error.value = null;
}

async function handleStartPairing() {
  errorScope.value = "pair";
  loading.value = true;
  error.value = null;
  try {
    const resp = await api.startPairing({
      access_point_id: sgtin.value,
      pin: pin.value,
      device_name: deviceName.value,
    });
    session.value = resp;
    if (resp.status !== "waiting_for_button") {
      error.value = resp.message;
    }
  } catch (err) {
    error.value =
      err instanceof Error ? err.message : "Could not initiate pairing";
  } finally {
    loading.value = false;
  }
}

async function handleTokenSignIn() {
  errorScope.value = "token";
  loading.value = true;
  error.value = null;
  try {
    const res = await api.signInWithToken({
      access_point_id: tokenSgtin.value,
      auth_token: authToken.value,
    });
    if (usePasskeyOnToken.value && passkeySupported) {
      try {
        await enablePasskeyLock(res.credentials);
        passkeyHint.value = getPasskeyVaultHint();
      } catch (pkErr) {
        // Fall back to localStorage cleanly if passkey prompt was cancelled or unsupported
        saveStoredCredentials(res.credentials);
        error.value =
          pkErr instanceof Error
            ? `${pkErr.message} Saved in localStorage instead.`
            : "Passkey setup failed; saved in localStorage instead.";
      }
    } else {
      saveStoredCredentials(res.credentials);
    }
    emit(
      "signedIn",
      res.rooms ? { status: res.status, rooms: res.rooms } : undefined
    );
  } catch (err) {
    error.value = err instanceof Error ? err.message : "Sign-in failed";
  } finally {
    loading.value = false;
  }
}
</script>

<template>
  <div class="flex min-h-screen flex-col items-center justify-center bg-[#f5f4f0] px-4 py-10 text-slate-900">
    <div class="w-full max-w-md space-y-5">
      <!-- Brand Header -->
      <div class="text-center">
        <div class="mx-auto mb-3 flex h-12 w-12 items-center justify-center rounded-2xl bg-gradient-to-br from-amber-500 to-orange-600 text-white shadow-sm">
          <Flame class="h-6 w-6" />
        </div>
        <h1 class="text-xl font-bold tracking-tight text-slate-900">
          Homewire
        </h1>
        <p class="mt-1 text-xs text-slate-500">
          Sign in to your Homematic IP Access Point — nothing is stored on the server
        </p>
      </div>

      <!-- Passkey origin guidance when opened on 127.0.0.1 instead of localhost -->
      <div
        v-if="onIpHost && webAuthnBrowserOk && localhostUrl"
        class="flex items-center justify-between gap-3 rounded-xl border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-xs text-amber-900"
      >
        <span>
          Passkeys require <code class="font-mono font-semibold">localhost</code> instead of an IP address.
        </span>
        <a
          :href="localhostUrl"
          class="inline-flex shrink-0 items-center gap-1 rounded-lg bg-amber-700 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-amber-800"
        >
          Use localhost
          <ExternalLink class="h-3 w-3" />
        </a>
      </div>

      <!-- Passkey-Protected Vault Card -->
      <div
        v-if="passkeyHint"
        class="space-y-3 rounded-2xl border border-emerald-200 bg-emerald-50/80 p-4 shadow-2xs"
      >
        <div class="flex items-center justify-between gap-3">
          <div class="flex items-center gap-2.5">
            <ShieldCheck class="h-5 w-5 shrink-0 text-emerald-700" />
            <div>
              <div class="text-xs font-semibold text-emerald-950">
                Passkey-Protected Access Point
              </div>
              <div class="font-mono text-[11px] text-emerald-800">
                {{ passkeyHint.masked_sgtin }}
              </div>
            </div>
          </div>

          <button
            type="button"
            @click="handleForgetPasskey"
            title="Forget passkey-encrypted credentials from this browser"
            class="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11px] font-medium text-emerald-800 hover:bg-rose-100 hover:text-rose-700"
          >
            <Trash2 class="h-3.5 w-3.5" />
            Forget
          </button>
        </div>

        <button
          type="button"
          :disabled="loading || !passkeySupported"
          @click="handlePasskeyUnlock"
          class="inline-flex w-full items-center justify-center gap-2 rounded-xl bg-emerald-700 py-2.5 text-xs font-semibold text-white hover:bg-emerald-800 disabled:opacity-50"
        >
          <Loader2 v-if="loading && errorScope === 'unlock'" class="h-4 w-4 animate-spin" />
          <Fingerprint v-else class="h-4 w-4" />
          Unlock with Passkey
        </button>

        <div
          v-if="error && errorScope === 'unlock'"
          class="flex items-start gap-2 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-800"
        >
          <AlertCircle class="mt-0.5 h-4 w-4 shrink-0 text-rose-600" />
          <span>{{ error }}</span>
        </div>
      </div>

      <!-- Main Sign-In Card -->
      <div class="overflow-hidden rounded-2xl border border-slate-200/90 bg-white shadow-sm">
        <div class="grid grid-cols-2 border-b border-slate-100 bg-slate-50/70 p-1 text-xs">
          <button
            type="button"
            @click="
              tab = 'pair';
              error = null;
            "
            :class="[
              'rounded-xl py-2 font-semibold transition',
              tab === 'pair'
                ? 'bg-white text-slate-900 shadow-2xs'
                : 'text-slate-500 hover:text-slate-800',
            ]"
          >
            Pair Access Point
          </button>
          <button
            type="button"
            @click="
              tab = 'token';
              session = null;
              error = null;
            "
            :class="[
              'rounded-xl py-2 font-semibold transition',
              tab === 'token'
                ? 'bg-white text-slate-900 shadow-2xs'
                : 'text-slate-500 hover:text-slate-800',
            ]"
          >
            Sign In with Token
          </button>
        </div>

        <div class="p-5">
          <template v-if="tab === 'pair'">
            <div
              v-if="session?.status === 'waiting_for_button'"
              class="space-y-4 py-3 text-center"
            >
              <div class="mx-auto flex h-14 w-14 items-center justify-center rounded-full bg-sky-100 text-sky-600">
                <Radio class="h-7 w-7 animate-pulse" />
              </div>
              <div>
                <h2 class="text-sm font-semibold text-slate-900">
                  Press the Blue Button Now
                </h2>
                <p class="mt-1 text-xs text-slate-600">
                  Press the illuminated blue button on top of your Homematic IP Access Point (
                  <span class="font-mono">{{ session.access_point_id }}</span>) to authorize sign-in.
                </p>
              </div>
              <div class="inline-flex items-center gap-2 rounded-full bg-slate-100 px-3 py-1.5 text-xs font-medium text-slate-700">
                <Loader2 class="h-3.5 w-3.5 animate-spin text-sky-600" />
                Waiting for button press…
              </div>
              <div
                v-if="error && errorScope === 'pair'"
                class="flex items-start gap-2 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-left text-xs text-rose-800"
              >
                <AlertCircle class="mt-0.5 h-4 w-4 shrink-0 text-rose-600" />
                <span>{{ error }}</span>
              </div>
              <div>
                <button
                  type="button"
                  @click="session = null"
                  class="text-xs font-medium text-slate-500 hover:text-slate-800"
                >
                  Cancel & edit SGTIN
                </button>
              </div>
            </div>

            <form v-else @submit.prevent="handleStartPairing" class="space-y-3.5">
              <label class="block text-xs">
                <span class="mb-1 block font-semibold text-slate-700">
                  Access Point ID (SGTIN)
                </span>
                <input
                  v-model="sgtin"
                  type="text"
                  required
                  placeholder="3014-F711-A000-0000-0000-0000"
                  class="w-full rounded-lg border border-slate-200 px-3 py-2 font-mono text-xs uppercase text-slate-900 focus:border-amber-500 focus:outline-none"
                />
                <span class="mt-1 block text-[11px] text-slate-500">
                  24-character hex SGTIN (0-9, A-F) on the bottom of your Homematic IP Access Point (hyphens optional).
                </span>
              </label>

              <div class="grid grid-cols-2 gap-3">
                <label class="block text-xs">
                  <span class="mb-1 block font-semibold text-slate-700">
                    PIN (optional)
                  </span>
                  <input
                    v-model="pin"
                    type="password"
                    placeholder="If set in app"
                    class="w-full rounded-lg border border-slate-200 px-3 py-2 text-xs text-slate-900 focus:border-amber-500 focus:outline-none"
                  />
                </label>

                <label class="block text-xs">
                  <span class="mb-1 block font-semibold text-slate-700">
                    Client Label
                  </span>
                  <input
                    v-model="deviceName"
                    type="text"
                    class="w-full rounded-lg border border-slate-200 px-3 py-2 text-xs text-slate-900 focus:border-amber-500 focus:outline-none"
                  />
                </label>
              </div>

              <p class="rounded-lg border border-slate-200/80 bg-slate-50 px-3 py-2 text-[11px] text-slate-600">
                Credentials will be stored locally in this browser's
                <code class="font-mono text-slate-800">localStorage</code> — nothing is saved on the server.
                <template v-if="passkeySupported">
                  You can enable <strong>Passkey Lock</strong> right after signing in.
                </template>
              </p>

              <div
                v-if="error && errorScope === 'pair'"
                class="flex items-start gap-2 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-800"
              >
                <AlertCircle class="mt-0.5 h-4 w-4 shrink-0 text-rose-600" />
                <span>{{ error }}</span>
              </div>

              <button
                type="submit"
                :disabled="loading || !sgtin.trim()"
                class="inline-flex w-full items-center justify-center gap-2 rounded-xl bg-slate-900 py-2.5 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-40"
              >
                <Loader2 v-if="loading && errorScope === 'pair'" class="h-4 w-4 animate-spin" />
                <KeyRound v-else class="h-4 w-4" />
                Pair & Sign In
              </button>
            </form>
          </template>

          <form v-else @submit.prevent="handleTokenSignIn" class="space-y-3.5">
            <label class="block text-xs">
              <span class="mb-1 block font-semibold text-slate-700">
                Access Point ID (SGTIN)
              </span>
              <input
                v-model="tokenSgtin"
                type="text"
                required
                placeholder="3014-F711-A000-0000-0000-0000"
                class="w-full rounded-lg border border-slate-200 px-3 py-2 font-mono text-xs uppercase text-slate-900 focus:border-amber-500 focus:outline-none"
              />
            </label>

            <label class="block text-xs">
              <span class="mb-1 block font-semibold text-slate-700">
                Auth Token
              </span>
              <input
                v-model="authToken"
                type="password"
                required
                placeholder="Paste your Homematic IP AuthToken"
                class="w-full rounded-lg border border-slate-200 px-3 py-2 font-mono text-xs text-slate-900 focus:border-amber-500 focus:outline-none"
              />
            </label>

            <p class="rounded-lg border border-slate-200/80 bg-slate-50 px-3 py-2 text-[11px] text-slate-600">
              Credentials will be stored locally in this browser's
              <code class="font-mono text-slate-800">localStorage</code> — nothing is saved on the server.
            </p>

            <label
              v-if="passkeySupported"
              class="flex cursor-pointer items-center gap-2 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs text-slate-700 hover:bg-slate-50"
            >
              <input
                v-model="usePasskeyOnToken"
                type="checkbox"
                class="h-3.5 w-3.5 rounded border-slate-300 text-emerald-600 focus:ring-emerald-500"
              />
              <Fingerprint class="h-3.5 w-3.5 shrink-0 text-emerald-700" />
              <span>Encrypt with a Passkey instead of plain localStorage</span>
            </label>

            <div
              v-if="error && errorScope === 'token'"
              class="flex items-start gap-2 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-800"
            >
              <AlertCircle class="mt-0.5 h-4 w-4 shrink-0 text-rose-600" />
              <span>{{ error }}</span>
            </div>

            <button
              type="submit"
              :disabled="loading || !tokenSgtin.trim() || !authToken.trim()"
              class="inline-flex w-full items-center justify-center gap-2 rounded-xl bg-slate-900 py-2.5 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-40"
            >
              <Loader2 v-if="loading && errorScope === 'token'" class="h-4 w-4 animate-spin" />
              <ArrowRight v-else class="h-4 w-4" />
              Sign In
            </button>
          </form>
        </div>
      </div>
    </div>
  </div>
</template>
