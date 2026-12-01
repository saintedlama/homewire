import type {
  AbsenceType,
  AccessPointCredentials,
  CopyProfileResultItem,
  CopyTarget,
  DeviceSummary,
  HeatingProfileDetail,
  HeatingProfileSummary,
  HeatingRoom,
  HomeBundle,
  HomeHeatingMode,
  HomeStatus,
  OptimisticPatchResponse,
  OverviewProfilesResponse,
  OverviewTarget,
  PairingStatusResponse,
  Period,
  ProfileDay,
  ProfileMetaPayload,
  SetHomeHeatingModeResponse,
  TokenSignInResponse,
} from "../types.ts";

const CLIENT_TOKEN_SALT = "jiLpVitHvWnIGD1yo7MA";
const PAIRING_TTL_MS = 10 * 60 * 1000;
const DEFAULT_MAX_CONCURRENT_PER_SGTIN = 2;
const DEFAULT_MIN_REQUEST_SPACING_MS = 100;
const DEFAULT_RETRY_DELAYS_MS = [1000, 2500];

export const SGTIN_HEX_REGEX = /^[0-9A-F]{24}$/;

export const DAY_NAMES = [
  "MONDAY",
  "TUESDAY",
  "WEDNESDAY",
  "THURSDAY",
  "FRIDAY",
  "SATURDAY",
  "SUNDAY",
] as const;

export const PROFILE_INDEX_TO_INT: Record<string, number> = {
  PROFILE_1: 0,
  PROFILE_2: 1,
  PROFILE_3: 2,
  PROFILE_4: 3,
  PROFILE_5: 4,
  PROFILE_6: 5,
};

export const COOLING_PROFILE_INDICES = new Set([
  "PROFILE_4",
  "PROFILE_5",
  "PROFILE_6",
]);

export const DEFAULT_PROFILE_NAMES: Record<string, string> = {
  PROFILE_1: "Profile 1 (Standard)",
  PROFILE_2: "Profile 2",
  PROFILE_3: "Profile 3",
  PROFILE_4: "Cooling 1",
  PROFILE_5: "Cooling 2",
  PROFILE_6: "Cooling 3",
};

const TIME_RE = /^(\d{2}):(\d{2})$/;
const HMIP_DATETIME_RE = /^(\d{4})[-_](\d{2})[-_](\d{2})[T ](\d{2}):(\d{2})$/;

export class HttpError extends Error {
  statusCode: number;

  constructor(message: string, statusCode = 400) {
    super(message);
    this.name = "HttpError";
    this.statusCode = statusCode;
  }
}

export interface HmipRequest {
  endpoint: string;
  method: string;
  headers: Record<string, string>;
  body?: string;
}

export interface HmipResponse {
  status: number;
  ok: boolean;
  text: string;
  retryAfter: string | null;
}

export type HmipTransport = (req: HmipRequest) => Promise<HmipResponse>;

export interface HmipClientOptions {
  transport?: HmipTransport;
  apiBase?: string;
  maxConcurrentPerSgtin?: number;
  minRequestSpacingMs?: number;
  retryDelaysMs?: number[];
}

interface PairingSession {
  sessionId: string;
  accessPointId: string;
  clientAuthToken: string;
  deviceId: string;
  createdAt: number;
}

interface QueueItem {
  taskFn: () => Promise<HmipResponse>;
  resolve: (value: HmipResponse) => void;
  reject: (reason: unknown) => void;
}

interface QueueState {
  activeCount: number;
  lastStartedAt: number;
  pending: QueueItem[];
  pumping: boolean;
}

interface RawHmipState {
  home?: {
    id?: string;
    connected?: boolean;
    dutyCycle?: number;
    carrierSense?: number;
    location?: { city?: string };
    functionalHomes?: {
      INDOOR_CLIMATE?: {
        absenceType?: string;
        absenceEndTime?: string | null;
        ecoTemperature?: number;
      };
    };
  };
  groups?: Record<string, Record<string, unknown>>;
  devices?: Record<string, Record<string, unknown>>;
}

export function normalizeSgtin(raw: string): string {
  const cleaned = String(raw ?? "").replace(/[-\s:]/g, "").toUpperCase();
  const qrMatch = /EQ01SG([0-9A-F]{24})/.exec(cleaned);
  if (qrMatch) {
    return qrMatch[1];
  }
  return cleaned;
}

export function isValidSgtin(sgtin: string): boolean {
  return SGTIN_HEX_REGEX.test(sgtin);
}

export function maskSgtin(sgtin: string | null | undefined): string | null {
  if (!sgtin) return null;
  if (sgtin.length <= 8) return sgtin;
  return `${sgtin.slice(0, 4)}••••${sgtin.slice(-4)}`;
}

export function formatHmipDateTime(value: string): string {
  const m = HMIP_DATETIME_RE.exec(String(value ?? "").trim());
  if (!m) {
    throw new HttpError(
      `Invalid date/time format '${value}', expected YYYY-MM-DD HH:MM`,
      400
    );
  }
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  const hour = Number(m[4]);
  const minute = Number(m[5]);

  if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59) {
    throw new HttpError(`Date/time out of range '${value}'`, 400);
  }

  const probe = new Date(Date.UTC(year, month - 1, day, hour, minute));
  if (
    probe.getUTCFullYear() !== year ||
    probe.getUTCMonth() !== month - 1 ||
    probe.getUTCDate() !== day
  ) {
    throw new HttpError(`Invalid calendar date '${value}'`, 400);
  }

  return `${m[1]}_${m[2]}_${m[3]} ${m[4]}:${m[5]}`;
}

export function timeStrToMinutes(value: string): number {
  const m = TIME_RE.exec(value.trim());
  if (!m) {
    throw new HttpError(`Invalid time format '${value}', expected HH:MM`, 400);
  }
  const hour = Number(m[1]);
  const minute = Number(m[2]);
  if (hour === 24 && minute === 0) return 1440;
  if (hour >= 0 && hour <= 23 && minute >= 0 && minute <= 59) {
    return hour * 60 + minute;
  }
  throw new HttpError(`Time out of range '${value}', expected 00:00..24:00`, 400);
}

export function minutesToTimeStr(minutes: number): string {
  if (minutes < 0 || minutes > 1440) {
    throw new HttpError(`Minutes out of range: ${minutes}`, 400);
  }
  if (minutes === 1440) return "24:00";
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
}

export function roundHalfDegree(value: number): number {
  return Math.round(value * 2) / 2;
}

export function validateProfileDays(days: ProfileDay[]): ProfileDay[] {
  if (!Array.isArray(days) || days.length !== 7) {
    throw new HttpError(
      "A heating profile must contain all 7 days (Monday..Sunday)",
      400
    );
  }

  const normalizedByIdx = new Map<number, ProfileDay>();
  for (const rawDay of days) {
    const dayIdx = rawDay?.day_index;
    if (!Number.isInteger(dayIdx) || dayIdx < 0 || dayIdx > 6) {
      throw new HttpError("Days must cover day_index 0..6", 400);
    }
    const expectedName = DAY_NAMES[dayIdx];
    const base = roundHalfDegree(Number(rawDay.base_value));
    if (Number.isNaN(base) || base < 4.5 || base > 30.5) {
      throw new HttpError(
        `Base temperature ${rawDay.base_value}°C must be between 4.5°C and 30.5°C`,
        400
      );
    }

    const rawPeriods = Array.isArray(rawDay.periods) ? rawDay.periods : [];
    if (rawPeriods.length > 13) {
      throw new HttpError(
        `${expectedName}: Homematic IP supports at most 13 periods per day (got ${rawPeriods.length})`,
        400
      );
    }

    const normalizedPeriods: Period[] = rawPeriods.map((p) => {
      const startMin = timeStrToMinutes(String(p.starttime ?? ""));
      const endMin = timeStrToMinutes(String(p.endtime ?? ""));
      if (startMin >= endMin) {
        throw new HttpError(
          `Period start (${p.starttime}) must be before end (${p.endtime})`,
          400
        );
      }
      const rounded = roundHalfDegree(Number(p.value));
      if (Number.isNaN(rounded) || rounded < 4.5 || rounded > 30.5) {
        throw new HttpError(
          `Temperature ${p.value}°C must be between 4.5°C and 30.5°C`,
          400
        );
      }
      return {
        starttime: minutesToTimeStr(startMin),
        endtime: minutesToTimeStr(endMin),
        value: rounded,
      };
    });

    const sorted = [...normalizedPeriods].sort(
      (a, b) => timeStrToMinutes(a.starttime) - timeStrToMinutes(b.starttime)
    );

    for (let i = 0; i < sorted.length - 1; i++) {
      const currEnd = timeStrToMinutes(sorted[i].endtime);
      const nextStart = timeStrToMinutes(sorted[i + 1].starttime);
      if (currEnd > nextStart) {
        throw new HttpError(
          `${expectedName}: overlapping periods (${sorted[i].starttime}-${sorted[i].endtime} and ${sorted[i + 1].starttime}-${sorted[i + 1].endtime})`,
          400
        );
      }
    }

    normalizedByIdx.set(dayIdx, {
      day_index: dayIdx,
      day_name: expectedName,
      base_value: base,
      periods: sorted,
    });
  }

  if (normalizedByIdx.size !== 7) {
    throw new HttpError("Days must cover day_index 0..6", 400);
  }

  return [0, 1, 2, 3, 4, 5, 6].map((i) => normalizedByIdx.get(i)!);
}

export async function buildClientToken(accessPointId: string): Promise<string> {
  if (!globalThis.crypto?.subtle) {
    throw new HttpError(
      "Web Crypto SHA-512 is required (open on http://localhost or https://).",
      500
    );
  }
  const encoded = new TextEncoder().encode(`${accessPointId}${CLIENT_TOKEN_SALT}`);
  const digest = await globalThis.crypto.subtle.digest("SHA-512", encoded);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0"))
    .join("")
    .toUpperCase();
}

export function buildClientCharacteristics(accessPointId: string) {
  return {
    clientCharacteristics: {
      apiVersion: "10",
      applicationIdentifier: "homematicip-python",
      applicationVersion: "1.0",
      deviceManufacturer: "none",
      deviceType: "Computer",
      language: "en_US",
      osType: "Browser",
      osVersion: "1.0",
    },
    id: accessPointId,
  };
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function parseRetryAfterMs(retryAfterHeader: string | null): number | null {
  if (!retryAfterHeader) return null;
  const sec = Number(retryAfterHeader);
  if (Number.isFinite(sec) && sec > 0) {
    return Math.min(10000, Math.max(200, Math.round(sec * 1000)));
  }
  return null;
}

function displayProfileName(index: string, name: string): string {
  const cleaned = (name ?? "").trim();
  if (cleaned) return cleaned;
  return DEFAULT_PROFILE_NAMES[index] ?? index;
}

export function createHmipGatewayTransport(apiBase = "/api/hmip"): HmipTransport {
  const normalizedBase = apiBase.replace(/\/+$/, "");
  return async (req: HmipRequest): Promise<HmipResponse> => {
    const cleanEndpoint = req.endpoint.replace(/^\/+/, "");
    const resp = await fetch(`${normalizedBase}/${cleanEndpoint}`, {
      method: req.method,
      headers: req.headers,
      body: req.body,
    });

    const text = await resp.text();
    if (resp.headers.get("x-hmip-proxy-error") === "1") {
      let detail = `Homematic gateway error (HTTP ${resp.status})`;
      if (text) {
        try {
          const parsed = JSON.parse(text) as { detail?: string };
          if (typeof parsed?.detail === "string" && parsed.detail) {
            detail = parsed.detail;
          }
        } catch {
          // ignore non-json gateway error body
        }
      }
      throw new HttpError(detail, resp.status);
    }

    return {
      status: resp.status,
      ok: resp.ok,
      text,
      retryAfter: resp.headers.get("retry-after"),
    };
  };
}

export class HmipClient {
  private transport: HmipTransport;
  private maxConcurrentPerSgtin: number;
  private minRequestSpacingMs: number;
  private retryDelaysMs: number[];
  private pairingSessions = new Map<string, PairingSession>();
  private queues = new Map<string, QueueState>();

  constructor(opts: HmipClientOptions = {}) {
    this.transport =
      opts.transport ?? createHmipGatewayTransport(opts.apiBase ?? "/api/hmip");
    this.maxConcurrentPerSgtin =
      opts.maxConcurrentPerSgtin ?? DEFAULT_MAX_CONCURRENT_PER_SGTIN;
    this.minRequestSpacingMs =
      opts.minRequestSpacingMs ?? DEFAULT_MIN_REQUEST_SPACING_MS;
    this.retryDelaysMs = Array.isArray(opts.retryDelaysMs)
      ? opts.retryDelaysMs
      : DEFAULT_RETRY_DELAYS_MS;
  }

  private prunePairingSessions() {
    const now = Date.now();
    for (const [id, sess] of this.pairingSessions.entries()) {
      if (now - sess.createdAt > PAIRING_TTL_MS) {
        this.pairingSessions.delete(id);
      }
    }
  }

  private enqueueForSgtin(
    sgtinKey: string | null | undefined,
    taskFn: () => Promise<HmipResponse>
  ): Promise<HmipResponse> {
    const key = sgtinKey || "__global__";
    let state = this.queues.get(key);
    if (!state) {
      state = { activeCount: 0, lastStartedAt: 0, pending: [], pumping: false };
      this.queues.set(key, state);
    }

    return new Promise((resolve, reject) => {
      state!.pending.push({ taskFn, resolve, reject });
      void this.pumpQueue(key, state!);
    });
  }

  private async pumpQueue(key: string, state: QueueState) {
    if (state.pumping) return;
    state.pumping = true;
    try {
      while (
        state.pending.length > 0 &&
        state.activeCount < this.maxConcurrentPerSgtin
      ) {
        if (this.minRequestSpacingMs > 0 && state.lastStartedAt > 0) {
          const wait = this.minRequestSpacingMs - (Date.now() - state.lastStartedAt);
          if (wait > 0) {
            await sleep(wait);
          }
        }
        if (
          state.pending.length === 0 ||
          state.activeCount >= this.maxConcurrentPerSgtin
        ) {
          break;
        }
        const item = state.pending.shift()!;
        state.activeCount += 1;
        state.lastStartedAt = Date.now();

        Promise.resolve()
          .then(() => item.taskFn())
          .then(item.resolve, item.reject)
          .finally(() => {
            state.activeCount -= 1;
            if (state.pending.length > 0) {
              void this.pumpQueue(key, state);
            } else if (state.activeCount === 0 && !state.pumping) {
              this.queues.delete(key);
            }
          });
      }
    } finally {
      state.pumping = false;
      if (state.activeCount === 0 && state.pending.length === 0) {
        this.queues.delete(key);
      }
    }
  }

  private async fetchWithRetry(
    req: HmipRequest,
    sgtinKey: string | null | undefined
  ): Promise<HmipResponse> {
    const maxAttempts = this.retryDelaysMs.length + 1;
    let lastResp: HmipResponse = { status: 500, ok: false, text: "", retryAfter: null };

    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      const resp = await this.enqueueForSgtin(sgtinKey, () => this.transport(req));
      lastResp = resp;

      if (resp.status !== 429 || attempt === maxAttempts - 1) {
        return resp;
      }

      const waitMs =
        parseRetryAfterMs(resp.retryAfter) ?? this.retryDelaysMs[attempt] ?? 1500;
      await sleep(waitMs);
    }

    return lastResp;
  }

  async lookupUrls(accessPointId: string): Promise<{ urlREST: string; urlWebSocket: string }> {
    const clientToken = await buildClientToken(accessPointId);
    const resp = await this.fetchWithRetry(
      {
        endpoint: "getHost",
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json",
          VERSION: "12",
          CLIENTAUTH: clientToken,
          "ACCESSPOINT-ID": accessPointId,
        },
        body: JSON.stringify(buildClientCharacteristics(accessPointId)),
      },
      accessPointId
    );

    let json: { urlREST?: string; urlWebSocket?: string; errorCode?: string } | null = null;
    if (resp.text) {
      try {
        json = JSON.parse(resp.text) as {
          urlREST?: string;
          urlWebSocket?: string;
          errorCode?: string;
        };
      } catch {
        json = null;
      }
    }

    if (!resp.ok) {
      const errCode = json?.errorCode ?? null;
      if (resp.status === 429) {
        throw new HttpError(
          "Homematic IP cloud rate limit reached (HTTP 429). Please wait a few seconds and retry.",
          429
        );
      }
      if (resp.status === 418 || resp.status === 400) {
        const codeLabel = errCode ? ` (${errCode})` : "";
        throw new HttpError(
          `Homematic IP cloud lookup rejected SGTIN ${maskSgtin(accessPointId)}${codeLabel} (HTTP ${resp.status}). ` +
            "Verify the exact 24-character hex SGTIN printed on the bottom of your Access Point (watch 0 vs O, 8 vs B), " +
            "ensure the Access Point is powered on and connected to the Homematic IP cloud " +
            "(note: HmIP-HCU1 is not supported via cloud lookup).",
          400
        );
      }
      throw new HttpError(
        `Failed to resolve Homematic IP cloud host (HTTP ${resp.status}${errCode ? `: ${errCode}` : ""}).`,
        502
      );
    }

    if (!json?.urlREST) {
      throw new HttpError("Homematic IP lookup did not return a REST URL.", 502);
    }

    return {
      urlREST: json.urlREST,
      urlWebSocket: json.urlWebSocket ?? "",
    };
  }

  private async restPost<T = Record<string, unknown>>(
    endpoint: string,
    body: unknown,
    creds: AccessPointCredentials | null,
    overrideHeaders?: Record<string, string>
  ): Promise<{ status: number; ok: boolean; data: T | null; text: string }> {
    if (!creds?.access_point_id && !overrideHeaders) {
      throw new HttpError("Sign in to your Homematic IP Access Point first.", 401);
    }

    const headers: Record<string, string> =
      overrideHeaders ??
      ({
        "content-type": "application/json",
        VERSION: "12",
        AUTHTOKEN: creds!.auth_token,
        CLIENTAUTH: await buildClientToken(creds!.access_point_id),
        "ACCESSPOINT-ID": creds!.access_point_id,
      } satisfies Record<string, string>);

    const sgtinForQueue = headers["ACCESSPOINT-ID"] ?? creds?.access_point_id;
    const resp = await this.fetchWithRetry(
      {
        endpoint: endpoint.replace(/^\/+/, ""),
        method: "POST",
        headers,
        body: body !== undefined ? JSON.stringify(body) : undefined,
      },
      sgtinForQueue
    );

    let data: T | null = null;
    if (resp.text) {
      try {
        data = JSON.parse(resp.text) as T;
      } catch {
        data = null;
      }
    }

    if (resp.status === 429) {
      throw new HttpError(
        "Homematic IP cloud rate limit reached (HTTP 429). Please wait a few seconds and retry.",
        429
      );
    }

    return { status: resp.status, ok: resp.ok, data, text: resp.text };
  }

  async fetchHomeState(
    creds: AccessPointCredentials | null
  ): Promise<{ state: RawHmipState }> {
    if (!creds?.access_point_id || !creds?.auth_token) {
      throw new HttpError("Sign in to your Homematic IP Access Point first.", 401);
    }
    const cleanSgtin = normalizeSgtin(creds.access_point_id);
    if (!isValidSgtin(cleanSgtin)) {
      throw new HttpError(
        "Access Point SGTIN must be 24 hexadecimal characters (0-9, A-F).",
        401
      );
    }
    const normalizedCreds: AccessPointCredentials = {
      access_point_id: cleanSgtin,
      auth_token: creds.auth_token.trim(),
    };

    const res = await this.restPost<RawHmipState & { errorCode?: string }>(
      "home/getCurrentState",
      buildClientCharacteristics(normalizedCreds.access_point_id),
      normalizedCreds
    );
    if (!res.ok || !res.data) {
      if (res.status === 401 || res.status === 403) {
        throw new HttpError("Authentication failed (token rejected or revoked).", 401);
      }
      const errCode = res.data?.errorCode;
      const msg = errCode
        ? `Homematic IP error: ${errCode}`
        : `Failed to fetch state from Homematic IP cloud (HTTP ${res.status}).`;
      throw new HttpError(msg, 502);
    }

    return { state: res.data };
  }

  buildHomeStatusFromState(
    creds: AccessPointCredentials,
    state: RawHmipState
  ): HomeStatus {
    const home = state.home ?? {};
    const indoor = home.functionalHomes?.INDOOR_CLIMATE;
    const absenceType: AbsenceType =
      typeof indoor?.absenceType === "string" && indoor.absenceType
        ? indoor.absenceType
        : "NOT_ABSENT";
    const absenceActive = Boolean(absenceType && absenceType !== "NOT_ABSENT");
    const absenceEndTime =
      typeof indoor?.absenceEndTime === "string" && indoor.absenceEndTime.trim()
        ? indoor.absenceEndTime
        : null;
    const ecoTemperature =
      typeof indoor?.ecoTemperature === "number" ? indoor.ecoTemperature : null;

    return {
      authenticated: true,
      connected: Boolean(home.connected ?? true),
      access_point_id: maskSgtin(creds.access_point_id),
      rest_url: null,
      home_name: home.location?.city ?? "Homematic IP Home",
      duty_cycle: typeof home.dutyCycle === "number" ? home.dutyCycle : null,
      carrier_sense: typeof home.carrierSense === "number" ? home.carrierSense : null,
      absence_active: absenceActive,
      absence_type: absenceType,
      absence_end_time: absenceEndTime,
      eco_temperature: ecoTemperature,
      last_synced_at: new Date().toISOString(),
      error: null,
    };
  }

  unauthenticatedStatus(): HomeStatus {
    return {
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
  }

  async getStatus(creds: AccessPointCredentials | null): Promise<HomeStatus> {
    const { status } = await this.getHome(creds);
    return status;
  }

  async getHome(creds: AccessPointCredentials | null): Promise<HomeBundle> {
    if (!creds?.access_point_id || !creds?.auth_token) {
      return {
        status: this.unauthenticatedStatus(),
        rooms: [],
      };
    }

    try {
      const { state } = await this.fetchHomeState(creds);
      return {
        status: this.buildHomeStatusFromState(creds, state),
        rooms: this.roomsFromState(state),
      };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      const isAuthErr = err instanceof HttpError && err.statusCode === 401;
      return {
        status: {
          authenticated: !isAuthErr,
          connected: false,
          access_point_id: maskSgtin(normalizeSgtin(creds.access_point_id)),
          rest_url: null,
          home_name: null,
          duty_cycle: null,
          carrier_sense: null,
          absence_active: false,
          absence_type: "NOT_ABSENT",
          absence_end_time: null,
          eco_temperature: null,
          last_synced_at: null,
          error: message,
        },
        rooms: [],
      };
    }
  }

  async verifyTokenCredentials(
    accessPointIdRaw: string,
    authTokenRaw: string
  ): Promise<TokenSignInResponse> {
    const sgtin = normalizeSgtin(accessPointIdRaw);
    if (!isValidSgtin(sgtin)) {
      throw new HttpError(
        "Access Point SGTIN must be 24 hexadecimal characters (0-9, A-F; hyphens, spaces, and colons are optional).",
        400
      );
    }
    const token = authTokenRaw.trim();
    if (!token) {
      throw new HttpError("Auth token is required.", 400);
    }

    await this.lookupUrls(sgtin);
    const creds: AccessPointCredentials = {
      access_point_id: sgtin,
      auth_token: token,
      rest_url: "",
    };
    const { state } = await this.fetchHomeState(creds);
    return {
      status: this.buildHomeStatusFromState(creds, state),
      rooms: this.roomsFromState(state),
      credentials: creds,
    };
  }

  async startPairing(
    accessPointIdRaw: string,
    pin = "",
    deviceName = "homewire"
  ): Promise<PairingStatusResponse> {
    this.prunePairingSessions();
    const sgtin = normalizeSgtin(accessPointIdRaw);
    if (!isValidSgtin(sgtin)) {
      throw new HttpError(
        "Access Point SGTIN must be 24 hexadecimal characters (0-9, A-F; hyphens, spaces, and colons are optional).",
        400
      );
    }

    await this.lookupUrls(sgtin);
    const clientAuthToken = await buildClientToken(sgtin);
    const deviceId = globalThis.crypto.randomUUID();
    const sessionId = globalThis.crypto.randomUUID().slice(0, 12);

    const headers: Record<string, string> = {
      "content-type": "application/json",
      accept: "application/json",
      VERSION: "12",
      CLIENTAUTH: clientAuthToken,
      "ACCESSPOINT-ID": sgtin,
    };
    if (pin.trim()) {
      headers.PIN = pin.trim();
    }

    const reqRes = await this.restPost<{ errorCode?: string }>(
      "auth/connectionRequest",
      {
        deviceId,
        deviceName: deviceName.trim() || "homewire",
        sgtin,
      },
      null,
      headers
    );

    if (!reqRes.ok) {
      const errCode = reqRes.data?.errorCode ?? "UNKNOWN";
      if (errCode === "INVALID_PIN") {
        return {
          session_id: sessionId,
          status: "invalid_pin",
          message: "The entered PIN was rejected by the Access Point.",
          access_point_id: maskSgtin(sgtin),
          credentials: null,
        };
      }
      if (errCode === "ASSIGNMENT_LOCKED") {
        return {
          session_id: sessionId,
          status: "assignment_locked",
          message:
            "Access Point assignment is locked. Press the button on your Access Point/HCU and retry.",
          access_point_id: maskSgtin(sgtin),
          credentials: null,
        };
      }
      return {
        session_id: sessionId,
        status: "error",
        message: `Connection request failed (${errCode}). Verify the 24-character SGTIN.`,
        access_point_id: maskSgtin(sgtin),
        credentials: null,
      };
    }

    this.pairingSessions.set(sessionId, {
      sessionId,
      accessPointId: sgtin,
      clientAuthToken,
      deviceId,
      createdAt: Date.now(),
    });

    return {
      session_id: sessionId,
      status: "waiting_for_button",
      message: "Press the blue button on top of your Homematic IP Access Point now.",
      access_point_id: maskSgtin(sgtin),
      credentials: null,
    };
  }

  async checkPairing(sessionId: string): Promise<PairingStatusResponse> {
    this.prunePairingSessions();
    const sess = this.pairingSessions.get(sessionId);
    if (!sess) {
      throw new HttpError("Pairing session not found or expired.", 404);
    }

    const headers: Record<string, string> = {
      "content-type": "application/json",
      accept: "application/json",
      VERSION: "12",
      CLIENTAUTH: sess.clientAuthToken,
      "ACCESSPOINT-ID": sess.accessPointId,
    };

    const ackRes = await this.restPost(
      "auth/isRequestAcknowledged",
      {
        deviceId: sess.deviceId,
        accessPointId: sess.accessPointId,
      },
      null,
      headers
    );

    if (ackRes.status !== 200) {
      return {
        session_id: sessionId,
        status: "waiting_for_button",
        message: "Waiting for you to press the blue button on the Access Point…",
        access_point_id: maskSgtin(sess.accessPointId),
        credentials: null,
      };
    }

    const tokenRes = await this.restPost<{ authToken?: string }>(
      "auth/requestAuthToken",
      { deviceId: sess.deviceId },
      null,
      headers
    );
    const authToken = tokenRes.data?.authToken;
    if (!tokenRes.ok || !authToken) {
      throw new HttpError("Failed to retrieve auth token after confirmation.", 502);
    }

    const confirmRes = await this.restPost(
      "auth/confirmAuthToken",
      { deviceId: sess.deviceId, authToken },
      null,
      headers
    );
    if (!confirmRes.ok) {
      throw new HttpError("Failed to confirm auth token with Access Point.", 502);
    }

    this.pairingSessions.delete(sessionId);

    return {
      session_id: sessionId,
      status: "completed",
      message: "Access Point paired! Saving credentials locally in your browser…",
      access_point_id: maskSgtin(sess.accessPointId),
      credentials: {
        access_point_id: sess.accessPointId,
        auth_token: authToken,
        rest_url: "",
      },
    };
  }

  private findHeatingGroup(state: RawHmipState, groupId: string): Record<string, unknown> {
    const groups = state.groups ?? {};
    const group = groups[groupId];
    if (!group || group.type !== "HEATING") {
      throw new HttpError(`Heating room ${groupId} not found.`, 404);
    }
    return group;
  }

  private mapGroupToRoom(
    state: RawHmipState,
    g: Record<string, unknown>,
    metaLabelByChildId: Map<string, string>
  ): HeatingRoom {
    const id = String(g.id ?? "");
    const activeIdx = typeof g.activeProfile === "string" ? g.activeProfile : null;
    const rawProfiles = (g.profiles as Record<string, Record<string, unknown>>) ?? {};

    const profiles: HeatingProfileSummary[] = Object.values(rawProfiles)
      .map((p) => {
        const idx = String(p.index ?? "");
        const name = typeof p.name === "string" ? p.name : "";
        return {
          id: String(p.profileId ?? `${id}-${idx}`),
          group_id: String(p.groupId ?? id),
          index: idx,
          name,
          display_name: displayProfileName(idx, name),
          visible: Boolean(p.visible ?? true),
          enabled: Boolean(p.enabled ?? true),
          is_active: idx === activeIdx,
          is_cooling: COOLING_PROFILE_INDICES.has(idx),
        };
      })
      .sort((a, b) => a.index.localeCompare(b.index));

    const devicesMap = state.devices ?? {};
    const channels = Array.isArray(g.channels) ? g.channels : [];
    const seenDevices = new Set<string>();
    const devices: DeviceSummary[] = [];

    for (const ch of channels as Array<{ deviceId?: string }>) {
      if (!ch.deviceId || seenDevices.has(ch.deviceId)) continue;
      seenDevices.add(ch.deviceId);
      const dev = devicesMap[ch.deviceId];
      if (!dev) continue;
      devices.push({
        id: ch.deviceId,
        label: String(dev.label ?? ch.deviceId),
        device_type: String(dev.type ?? "DEVICE"),
        low_bat: Boolean(dev.lowBat ?? false),
        unreach: Boolean(dev.unreach ?? false),
      });
    }

    const actualTemp =
      typeof g.actualTemperature === "number"
        ? g.actualTemperature
        : typeof g.valveActualTemperature === "number"
          ? g.valveActualTemperature
          : null;

    const metaLabel = metaLabelByChildId.get(id) ?? null;

    return {
      id,
      label: String(g.label ?? metaLabel ?? "Room"),
      meta_group_label: metaLabel,
      actual_temperature: actualTemp,
      set_point_temperature:
        typeof g.setPointTemperature === "number" ? g.setPointTemperature : null,
      min_temperature: typeof g.minTemperature === "number" ? g.minTemperature : 5.0,
      max_temperature: typeof g.maxTemperature === "number" ? g.maxTemperature : 30.0,
      humidity: typeof g.humidity === "number" ? g.humidity : null,
      valve_position: typeof g.valvePosition === "number" ? g.valvePosition : null,
      window_state: typeof g.windowState === "string" ? g.windowState : null,
      control_mode: typeof g.controlMode === "string" ? g.controlMode : "AUTOMATIC",
      boost_mode: Boolean(g.boostMode ?? false),
      boost_duration: typeof g.boostDuration === "number" ? g.boostDuration : 15,
      cooling: Boolean(g.cooling ?? false),
      cooling_allowed: Boolean(g.coolingAllowed ?? false),
      low_bat: Boolean(g.lowBat ?? false),
      unreach: Boolean(g.unreach ?? false),
      duty_cycle: Boolean(g.dutyCycle ?? false),
      active_profile_index: activeIdx,
      profiles,
      devices,
    };
  }

  roomsFromState(state: RawHmipState): HeatingRoom[] {
    const groups = Object.values(state.groups ?? {});

    const metaLabelByChildId = new Map<string, string>();
    for (const g of groups) {
      if (g.type === "META" && Array.isArray(g.groups)) {
        const label = typeof g.label === "string" ? g.label : "";
        for (const childId of g.groups) {
          if (typeof childId === "string" && label) {
            metaLabelByChildId.set(childId, label);
          }
        }
      }
    }

    return groups
      .filter((g) => g.type === "HEATING")
      .map((g) => this.mapGroupToRoom(state, g, metaLabelByChildId))
      .sort((a, b) => a.label.localeCompare(b.label));
  }

  async listRooms(creds: AccessPointCredentials | null): Promise<HeatingRoom[]> {
    const { state } = await this.fetchHomeState(creds);
    return this.roomsFromState(state);
  }

  async getProfile(
    creds: AccessPointCredentials | null,
    groupId: string,
    profileIndex: string,
    stateOverride: RawHmipState | null = null,
    metaOverride: {
      profile_name?: string;
      profile_id?: string | null;
      visible?: boolean;
      enabled?: boolean;
      is_active?: boolean;
    } | null = null
  ): Promise<HeatingProfileDetail> {
    let profileName = "";
    let profileId: string | null = null;
    let visible = true;
    let enabled = true;
    let isActive = false;
    let homeIdFallback = "";

    if (metaOverride && !stateOverride && metaOverride.profile_name !== undefined) {
      profileName = metaOverride.profile_name;
      profileId = metaOverride.profile_id ?? null;
      visible = Boolean(metaOverride.visible ?? true);
      enabled = Boolean(metaOverride.enabled ?? true);
      isActive = Boolean(metaOverride.is_active ?? false);
    } else {
      const state = stateOverride ?? (await this.fetchHomeState(creds)).state;
      const group = this.findHeatingGroup(state, groupId);
      const rawProfiles = (group.profiles as Record<string, Record<string, unknown>>) ?? {};
      const summaryRaw = Object.values(rawProfiles).find(
        (p) => p.index === profileIndex
      );
      if (!summaryRaw) {
        throw new HttpError(
          `Profile ${profileIndex} not found in room ${String(group.label ?? groupId)}.`,
          404
        );
      }

      profileName = typeof summaryRaw.name === "string" ? summaryRaw.name : "";
      profileId =
        typeof summaryRaw.profileId === "string" ? summaryRaw.profileId : null;
      visible = Boolean(summaryRaw.visible ?? true);
      enabled = Boolean(summaryRaw.enabled ?? true);
      const activeIdx =
        typeof group.activeProfile === "string" ? group.activeProfile : null;
      isActive = profileIndex === activeIdx;
      homeIdFallback = state.home?.id ?? "";
    }

    const res = await this.restPost<{
      id?: string;
      groupId?: string;
      homeId?: string;
      type?: string;
      profileDays?: Record<
        string,
        {
          baseValue?: number;
          periods?: Array<{ starttime: string; endtime: string; value: number }>;
        }
      >;
    }>(
      "group/heating/getProfile",
      {
        groupId,
        profileIndex,
        profileName,
      },
      creds
    );

    if (!res.ok || !res.data || !res.data.profileDays) {
      throw new HttpError(
        `Failed to load profile ${profileIndex} (HTTP ${res.status}).`,
        502
      );
    }

    const js = res.data;
    const days: ProfileDay[] = DAY_NAMES.map((dayName, idx) => {
      const rawDay = js.profileDays?.[dayName];
      const baseValue =
        typeof rawDay?.baseValue === "number" ? rawDay.baseValue : 17.0;
      const periods: Period[] = Array.isArray(rawDay?.periods)
        ? rawDay.periods.map((p) => ({
            starttime: p.starttime,
            endtime: p.endtime,
            value: Number(p.value),
          }))
        : [];
      return {
        day_index: idx,
        day_name: dayName,
        base_value: baseValue,
        periods,
      };
    });

    return {
      id: String(js.id ?? profileId ?? `${groupId}-${profileIndex}`),
      group_id: String(js.groupId ?? groupId),
      index: profileIndex,
      name: profileName,
      display_name: displayProfileName(profileIndex, profileName),
      visible,
      enabled,
      is_active: isActive,
      is_cooling: COOLING_PROFILE_INDICES.has(profileIndex),
      home_id: String(js.homeId ?? homeIdFallback),
      profile_type: String(js.type ?? "HEATING_COOLING"),
      days,
    };
  }

  async getOverviewProfiles(
    creds: AccessPointCredentials | null,
    targets: OverviewTarget[]
  ): Promise<OverviewProfilesResponse> {
    if (!Array.isArray(targets) || targets.length === 0 || targets.length > 64) {
      throw new HttpError("Overview targets must contain 1 to 64 items.", 400);
    }

    const needsState = targets.some((t) => t.profile_name === undefined);
    const state = needsState ? (await this.fetchHomeState(creds)).state : null;

    const profiles: Record<string, HeatingProfileDetail | null> = {};
    const errors: Record<string, string> = {};

    for (const target of targets) {
      const key = `${target.group_id}:${target.profile_index}`;
      try {
        const detail = state
          ? await this.getProfile(
              creds,
              target.group_id,
              target.profile_index,
              state
            )
          : await this.getProfile(
              creds,
              target.group_id,
              target.profile_index,
              null,
              {
                profile_name: target.profile_name ?? "",
                profile_id: target.profile_id ?? null,
                visible: target.visible ?? true,
                enabled: target.enabled ?? true,
                is_active: target.is_active ?? false,
              }
            );
        profiles[key] = detail;
      } catch (err) {
        profiles[key] = null;
        errors[key] = err instanceof Error ? err.message : String(err);
      }
    }

    return { profiles, errors };
  }

  async updateProfile(
    creds: AccessPointCredentials | null,
    groupId: string,
    profileIndex: string,
    name: string | null | undefined,
    daysInput: ProfileDay[],
    stateOverride: RawHmipState | null = null,
    profileMeta: ProfileMetaPayload | null = null
  ): Promise<HeatingProfileDetail> {
    const days = validateProfileDays(daysInput);

    const existing = profileMeta
      ? {
          id: profileMeta.id,
          home_id: profileMeta.home_id,
          profile_type: profileMeta.profile_type ?? "HEATING_COOLING",
          name: typeof name === "string" ? name : "",
          visible: profileMeta.visible ?? true,
          enabled: profileMeta.enabled ?? true,
          is_active: profileMeta.is_active ?? false,
        }
      : await this.getProfile(creds, groupId, profileIndex, stateOverride);

    const nextName =
      name !== undefined && name !== null ? name.trim() : existing.name;

    const profileDaysPayload: Record<string, unknown> = {};
    for (const d of days) {
      const dayOfWeek = DAY_NAMES[d.day_index];
      profileDaysPayload[dayOfWeek] = {
        baseValue: d.base_value,
        dayOfWeek,
        periods: d.periods.map((p) => ({
          starttime: p.starttime,
          endtime: p.endtime,
          value: p.value,
          starttimeAsMinutesOfDay: timeStrToMinutes(p.starttime),
          endtimeAsMinutesOfDay: timeStrToMinutes(p.endtime),
        })),
      };
    }

    const res = await this.restPost<{ errorCode?: string }>(
      "group/heating/updateProfile",
      {
        groupId,
        profile: {
          groupId,
          homeId: existing.home_id,
          id: existing.id,
          index: profileIndex,
          name: nextName,
          profileDays: profileDaysPayload,
          type: existing.profile_type,
        },
        profileIndex,
      },
      creds
    );

    if (!res.ok) {
      const err = res.data?.errorCode ?? `HTTP ${res.status}`;
      throw new HttpError(`Homematic IP rejected profile update: ${err}`, 502);
    }

    return {
      id: existing.id,
      group_id: groupId,
      index: profileIndex,
      name: nextName,
      display_name: displayProfileName(profileIndex, nextName),
      visible: Boolean(existing.visible),
      enabled: Boolean(existing.enabled),
      is_active: Boolean(existing.is_active),
      is_cooling: COOLING_PROFILE_INDICES.has(profileIndex),
      home_id: existing.home_id,
      profile_type: existing.profile_type,
      days,
    };
  }

  async setHomeHeatingMode(
    creds: AccessPointCredentials | null,
    params: {
      mode: HomeHeatingMode;
      current_absence_type?: AbsenceType;
      end_time?: string;
      temperature?: number;
    },
    { noRefresh = false } = {}
  ): Promise<SetHomeHeatingModeResponse> {
    let formattedEndTime: string | undefined;
    let roundedTemp: number | undefined;

    if (params.mode === "HOLIDAY") {
      if (!params.end_time || !params.end_time.trim()) {
        throw new HttpError("Holiday mode requires an end date and time.", 400);
      }
      formattedEndTime = formatHmipDateTime(params.end_time);

      if (typeof params.temperature !== "number" || Number.isNaN(params.temperature)) {
        throw new HttpError("Holiday mode requires a target temperature.", 400);
      }
      roundedTemp = roundHalfDegree(params.temperature);
      if (roundedTemp < 4.5 || roundedTemp > 30.5) {
        throw new HttpError(
          `Temperature ${params.temperature}°C must be between 4.5°C and 30.5°C`,
          400
        );
      }
    }

    let currentAbsence = params.current_absence_type;
    if (!currentAbsence) {
      const { state } = await this.fetchHomeState(creds);
      currentAbsence =
        state.home?.functionalHomes?.INDOOR_CLIMATE?.absenceType ?? "NOT_ABSENT";
    }

    let nextAbsenceType: AbsenceType = "NOT_ABSENT";
    let nextEndTime: string | null = null;

    if (params.mode === "AUTOMATIC") {
      if (currentAbsence === "VACATION") {
        const res = await this.restPost<{ errorCode?: string }>(
          "home/heating/deactivateVacation",
          undefined,
          creds
        );
        if (!res.ok) {
          const err = res.data?.errorCode ?? `HTTP ${res.status}`;
          throw new HttpError(`Failed to deactivate holiday mode: ${err}`, 502);
        }
      } else if (currentAbsence !== "NOT_ABSENT") {
        const res = await this.restPost<{ errorCode?: string }>(
          "home/heating/deactivateAbsence",
          undefined,
          creds
        );
        if (!res.ok) {
          const err = res.data?.errorCode ?? `HTTP ${res.status}`;
          throw new HttpError(`Failed to deactivate eco mode: ${err}`, 502);
        }
      }
      nextAbsenceType = "NOT_ABSENT";
      nextEndTime = null;
    } else if (params.mode === "ECO") {
      if (currentAbsence === "VACATION") {
        const deactRes = await this.restPost<{ errorCode?: string }>(
          "home/heating/deactivateVacation",
          undefined,
          creds
        );
        if (!deactRes.ok) {
          const err = deactRes.data?.errorCode ?? `HTTP ${deactRes.status}`;
          throw new HttpError(`Failed to exit holiday mode before Eco: ${err}`, 502);
        }
      }
      const ecoRes = await this.restPost<{ errorCode?: string }>(
        "home/heating/activateAbsencePermanent",
        undefined,
        creds
      );
      if (!ecoRes.ok) {
        const err = ecoRes.data?.errorCode ?? `HTTP ${ecoRes.status}`;
        throw new HttpError(`Failed to activate eco mode: ${err}`, 502);
      }
      nextAbsenceType = "PERMANENT";
      nextEndTime = null;
    } else if (params.mode === "HOLIDAY") {
      if (
        currentAbsence === "PERMANENT" ||
        currentAbsence === "PERIOD" ||
        currentAbsence === "PARTY"
      ) {
        const deactRes = await this.restPost<{ errorCode?: string }>(
          "home/heating/deactivateAbsence",
          undefined,
          creds
        );
        if (!deactRes.ok) {
          const err = deactRes.data?.errorCode ?? `HTTP ${deactRes.status}`;
          throw new HttpError(`Failed to exit eco mode before Holiday: ${err}`, 502);
        }
      }
      const vacRes = await this.restPost<{ errorCode?: string }>(
        "home/heating/activateVacation",
        {
          endTime: formattedEndTime!,
          temperature: roundedTemp!,
        },
        creds
      );
      if (!vacRes.ok) {
        const err = vacRes.data?.errorCode ?? `HTTP ${vacRes.status}`;
        throw new HttpError(`Failed to activate holiday mode: ${err}`, 502);
      }
      nextAbsenceType = "VACATION";
      nextEndTime = formattedEndTime!;
    }

    if (noRefresh) {
      return {
        ok: true,
        mode: params.mode,
        absence_type: nextAbsenceType,
        absence_end_time: nextEndTime,
        absence_active: nextAbsenceType !== "NOT_ABSENT",
      };
    }

    const { state } = await this.fetchHomeState(creds);
    return {
      ok: true,
      mode: params.mode,
      status: this.buildHomeStatusFromState(creds!, state),
      rooms: this.roomsFromState(state),
    };
  }

  async setActiveProfile(
    creds: AccessPointCredentials | null,
    groupId: string,
    profileIndex: string,
    { noRefresh = true } = {}
  ): Promise<OptimisticPatchResponse> {
    const idxInt = PROFILE_INDEX_TO_INT[profileIndex];
    if (idxInt === undefined) {
      throw new HttpError(`Unknown profile index '${profileIndex}'.`, 400);
    }

    const res = await this.restPost<{ errorCode?: string }>(
      "group/heating/setActiveProfile",
      { groupId, profileIndex: idxInt },
      creds
    );
    if (!res.ok) {
      const err = res.data?.errorCode ?? `HTTP ${res.status}`;
      throw new HttpError(`Failed to switch profile: ${err}`, 502);
    }

    if (noRefresh) {
      return { ok: true, id: groupId, active_profile_index: profileIndex };
    }
    return { ok: true, id: groupId, active_profile_index: profileIndex };
  }

  async setControlMode(
    creds: AccessPointCredentials | null,
    groupId: string,
    controlMode: "AUTOMATIC" | "MANUAL"
  ): Promise<OptimisticPatchResponse> {
    const res = await this.restPost<{ errorCode?: string }>(
      "group/heating/setControlMode",
      { groupId, controlMode },
      creds
    );
    if (!res.ok) {
      const err = res.data?.errorCode ?? `HTTP ${res.status}`;
      throw new HttpError(`Failed to set control mode: ${err}`, 502);
    }

    return { ok: true, id: groupId, control_mode: controlMode };
  }

  async setPointTemperature(
    creds: AccessPointCredentials | null,
    groupId: string,
    temperature: number
  ): Promise<OptimisticPatchResponse> {
    if (typeof temperature !== "number" || Number.isNaN(temperature)) {
      throw new HttpError("Temperature must be a number.", 400);
    }
    const rounded = roundHalfDegree(temperature);
    if (rounded < 4.5 || rounded > 30.5) {
      throw new HttpError(
        `Temperature ${temperature}°C must be between 4.5°C and 30.5°C`,
        400
      );
    }
    const res = await this.restPost<{ errorCode?: string }>(
      "group/heating/setSetPointTemperature",
      { groupId, setPointTemperature: rounded },
      creds
    );
    if (!res.ok) {
      const err = res.data?.errorCode ?? `HTTP ${res.status}`;
      throw new HttpError(`Failed to set temperature: ${err}`, 502);
    }

    return { ok: true, id: groupId, set_point_temperature: rounded };
  }

  async setBoost(
    creds: AccessPointCredentials | null,
    groupId: string,
    enable: boolean
  ): Promise<OptimisticPatchResponse> {
    const res = await this.restPost<{ errorCode?: string }>(
      "group/heating/setBoost",
      { groupId, boost: enable },
      creds
    );
    if (!res.ok) {
      const err = res.data?.errorCode ?? `HTTP ${res.status}`;
      throw new HttpError(`Failed to toggle boost: ${err}`, 502);
    }

    return { ok: true, id: groupId, boost_mode: enable };
  }

  async copyProfile(
    creds: AccessPointCredentials | null,
    params: {
      source_group_id: string;
      source_profile_index: string;
      source_name?: string;
      source_days?: ProfileDay[];
      targets: CopyTarget[];
      copy_name: boolean;
      activate_on_target: boolean;
    }
  ): Promise<CopyProfileResultItem[]> {
    const { state } = await this.fetchHomeState(creds);
    const source = params.source_days
      ? {
          name: params.source_name ?? "",
          days: validateProfileDays(params.source_days),
        }
      : await this.getProfile(
          creds,
          params.source_group_id,
          params.source_profile_index,
          state
        );
    const rooms = this.roomsFromState(state);
    const labelById = new Map(rooms.map((r) => [r.id, r.label]));

    const results: CopyProfileResultItem[] = [];
    for (const target of params.targets) {
      const roomLabel = labelById.get(target.group_id) ?? target.group_id;
      try {
        await this.updateProfile(
          creds,
          target.group_id,
          target.profile_index,
          params.copy_name ? source.name : undefined,
          source.days,
          state
        );
        if (params.activate_on_target) {
          const idxInt = PROFILE_INDEX_TO_INT[target.profile_index];
          if (idxInt === undefined) {
            throw new HttpError(`Unknown profile index '${target.profile_index}'.`, 400);
          }
          const actRes = await this.restPost<{ errorCode?: string }>(
            "group/heating/setActiveProfile",
            { groupId: target.group_id, profileIndex: idxInt },
            creds
          );
          if (!actRes.ok) {
            const err = actRes.data?.errorCode ?? `HTTP ${actRes.status}`;
            throw new HttpError(`Failed to switch profile: ${err}`, 502);
          }
        }
        results.push({
          group_id: target.group_id,
          room_label: roomLabel,
          profile_index: target.profile_index,
          success: true,
          error: null,
        });
      } catch (err) {
        results.push({
          group_id: target.group_id,
          room_label: roomLabel,
          profile_index: target.profile_index,
          success: false,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }

    return results;
  }
}
