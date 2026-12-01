import assert from "node:assert/strict";
import crypto from "node:crypto";
import { describe, it } from "node:test";
import type { AccessPointCredentials, ProfileDay } from "../src/types.ts";
import {
  buildClientToken,
  DAY_NAMES,
  formatHmipDateTime,
  HmipClient,
  type HmipRequest,
  type HmipResponse,
  HttpError,
  isValidSgtin,
  maskSgtin,
  minutesToTimeStr,
  normalizeSgtin,
  roundHalfDegree,
  timeStrToMinutes,
  validateProfileDays,
} from "../src/utils/hmipClient.ts";

const TEST_SGTIN = "3014F711A000000000009999";
const UNPROVISIONED_SGTIN = "3014F711A000000000000418";
const TEST_TOKEN = "MOCK_AUTH_TOKEN_12345";
const MOCK_REST_URL = "https://mock-rest.homematic.com:6969";

function makeBlankWeek(base = 17.0): ProfileDay[] {
  return DAY_NAMES.map((dayName, idx) => ({
    day_index: idx,
    day_name: dayName,
    base_value: base,
    periods: [],
  }));
}

function getHeader(headers: Record<string, string>, target: string): string | undefined {
  const lower = target.toLowerCase();
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() === lower) return v;
  }
  return undefined;
}

function makeMockCloud() {
  const calls: Array<{
    url: string;
    body: Record<string, any> | undefined;
    headers: Record<string, string>;
  }> = [];
  let acknowledged = false;

  const indoorClimate: {
    absenceType: string;
    absenceEndTime: string | null;
    ecoTemperature: number;
  } = {
    absenceType: "NOT_ABSENT",
    absenceEndTime: null,
    ecoTemperature: 17.0,
  };

  const profiles: Record<
    string,
    {
      name: string;
      profileDays: Record<string, { baseValue: number; periods: any[] }>;
    }
  > = {
    "room-living:PROFILE_1": {
      name: "Standard",
      profileDays: {
        MONDAY: {
          baseValue: 17.0,
          periods: [{ starttime: "06:00", endtime: "08:30", value: 21.0 }],
        },
        TUESDAY: { baseValue: 17.0, periods: [] },
        WEDNESDAY: { baseValue: 17.0, periods: [] },
        THURSDAY: { baseValue: 17.0, periods: [] },
        FRIDAY: { baseValue: 17.0, periods: [] },
        SATURDAY: { baseValue: 17.5, periods: [] },
        SUNDAY: { baseValue: 17.5, periods: [] },
      },
    },
    "room-office:PROFILE_1": {
      name: "Office",
      profileDays: {
        MONDAY: { baseValue: 17.0, periods: [] },
        TUESDAY: { baseValue: 17.0, periods: [] },
        WEDNESDAY: { baseValue: 17.0, periods: [] },
        THURSDAY: { baseValue: 17.0, periods: [] },
        FRIDAY: { baseValue: 17.0, periods: [] },
        SATURDAY: { baseValue: 17.0, periods: [] },
        SUNDAY: { baseValue: 17.0, periods: [] },
      },
    },
  };

  const roomsState: Record<string, any> = {
    "room-living": {
      id: "room-living",
      type: "HEATING",
      label: "Living Room",
      actualTemperature: 20.4,
      setPointTemperature: 21.0,
      minTemperature: 5.0,
      maxTemperature: 30.0,
      humidity: 48,
      valvePosition: 0.35,
      windowState: "CLOSED",
      controlMode: "AUTOMATIC",
      boostMode: false,
      boostDuration: 15,
      activeProfile: "PROFILE_1",
      profiles: {
        p1: {
          profileId: "p1",
          groupId: "room-living",
          index: "PROFILE_1",
          name: "Standard",
          visible: true,
          enabled: true,
        },
        p2: {
          profileId: "p2",
          groupId: "room-living",
          index: "PROFILE_2",
          name: "Home Office",
          visible: true,
          enabled: true,
        },
      },
      channels: [{ deviceId: "dev-1" }],
    },
    "room-office": {
      id: "room-office",
      type: "HEATING",
      label: "Office",
      valveActualTemperature: 19.2,
      setPointTemperature: 19.5,
      minTemperature: 5.0,
      maxTemperature: 30.0,
      controlMode: "AUTOMATIC",
      boostMode: false,
      activeProfile: "PROFILE_1",
      profiles: {
        p1: {
          profileId: "p1",
          groupId: "room-office",
          index: "PROFILE_1",
          name: "Office",
          visible: true,
          enabled: true,
        },
      },
      channels: [],
    },
  };

  const gatewayTransport = async (req: HmipRequest): Promise<HmipResponse> => {
    const url =
      req.endpoint === "getHost"
        ? "https://lookup.homematic.com:48335/getHost"
        : `${MOCK_REST_URL}/hmip/${req.endpoint}`;
    const body = req.body ? JSON.parse(req.body) : undefined;
    const headers = req.headers ?? {};
    calls.push({ url, body, headers });

    const jsonRes = (data: unknown, status = 200): HmipResponse => ({
      status,
      ok: status >= 200 && status < 300,
      text: JSON.stringify(data),
      retryAfter: null,
    });

    if (url.endsWith("/getHost")) {
      if (body?.id === UNPROVISIONED_SGTIN) {
        return jsonRes({ errorCode: "INVALID_REQUEST" }, 418);
      }
      return jsonRes({
        urlREST: MOCK_REST_URL,
        urlWebSocket: "wss://mock-ws.homematic.com:8888",
      });
    }

    if (url.endsWith("/hmip/auth/connectionRequest")) {
      return jsonRes({}, 200);
    }
    if (url.endsWith("/hmip/auth/isRequestAcknowledged")) {
      return jsonRes({}, acknowledged ? 200 : 400);
    }
    if (url.endsWith("/hmip/auth/requestAuthToken")) {
      return jsonRes({ authToken: TEST_TOKEN }, 200);
    }
    if (url.endsWith("/hmip/auth/confirmAuthToken")) {
      return jsonRes({ clientId: "client-1" }, 200);
    }

    if (getHeader(headers, "AUTHTOKEN") !== TEST_TOKEN) {
      return jsonRes({ errorCode: "INVALID_TOKEN" }, 401);
    }

    if (url.endsWith("/hmip/home/getCurrentState")) {
      return jsonRes({
        home: {
          id: "home-1",
          connected: true,
          dutyCycle: 4,
          carrierSense: 1,
          location: { city: "Berlin" },
          functionalHomes: { INDOOR_CLIMATE: { ...indoorClimate } },
        },
        groups: roomsState,
        devices: {
          "dev-1": {
            id: "dev-1",
            label: "Thermostat Living",
            type: "HEATING_THERMOSTAT",
            lowBat: false,
            unreach: false,
          },
        },
      });
    }

    if (url.endsWith("/hmip/home/heating/activateAbsencePermanent")) {
      assert.equal(req.body, undefined);
      indoorClimate.absenceType = "PERMANENT";
      indoorClimate.absenceEndTime = null;
      return jsonRes({});
    }
    if (url.endsWith("/hmip/home/heating/deactivateAbsence")) {
      assert.equal(req.body, undefined);
      indoorClimate.absenceType = "NOT_ABSENT";
      indoorClimate.absenceEndTime = null;
      return jsonRes({});
    }
    if (url.endsWith("/hmip/home/heating/activateVacation")) {
      indoorClimate.absenceType = "VACATION";
      indoorClimate.absenceEndTime = body?.endTime ?? null;
      return jsonRes({});
    }
    if (url.endsWith("/hmip/home/heating/deactivateVacation")) {
      assert.equal(req.body, undefined);
      indoorClimate.absenceType = "NOT_ABSENT";
      indoorClimate.absenceEndTime = null;
      return jsonRes({});
    }
    if (url.endsWith("/hmip/group/heating/getProfile")) {
      const key = `${body!.groupId}:${body!.profileIndex}`;
      const prof = profiles[key] ?? {
        name: "",
        profileDays: {
          MONDAY: { baseValue: 17.0, periods: [] },
          TUESDAY: { baseValue: 17.0, periods: [] },
          WEDNESDAY: { baseValue: 17.0, periods: [] },
          THURSDAY: { baseValue: 17.0, periods: [] },
          FRIDAY: { baseValue: 17.0, periods: [] },
          SATURDAY: { baseValue: 17.0, periods: [] },
          SUNDAY: { baseValue: 17.0, periods: [] },
        },
      };
      return jsonRes({
        id: `prof-${body!.groupId}-${body!.profileIndex}`,
        homeId: "home-1",
        groupId: body!.groupId,
        type: "HEATING_COOLING",
        profileDays: prof.profileDays,
      });
    }
    if (url.endsWith("/hmip/group/heating/updateProfile")) {
      const { groupId, profileIndex, profile } = body!;
      profiles[`${groupId}:${profileIndex}`] = {
        name: profile.name,
        profileDays: profile.profileDays,
      };
      return jsonRes({});
    }
    if (url.endsWith("/hmip/group/heating/setActiveProfile")) {
      roomsState[body!.groupId].activeProfile = `PROFILE_${body!.profileIndex + 1}`;
      return jsonRes({});
    }
    if (url.endsWith("/hmip/group/heating/setControlMode")) {
      roomsState[body!.groupId].controlMode = body!.controlMode;
      return jsonRes({});
    }
    if (url.endsWith("/hmip/group/heating/setSetPointTemperature")) {
      roomsState[body!.groupId].setPointTemperature = body!.setPointTemperature;
      return jsonRes({});
    }
    if (url.endsWith("/hmip/group/heating/setBoost")) {
      roomsState[body!.groupId].boostMode = body!.boost;
      return jsonRes({});
    }

    return jsonRes({}, 404);
  };

  return {
    calls,
    gatewayTransport,
    setAcknowledged: (v: boolean) => {
      acknowledged = v;
    },
  };
}

describe("Browser SGTIN, SHA-512 & Validation Helpers", () => {
  it("normalizes, extracts from QR payloads, validates, and masks SGTINs", () => {
    const raw = "3014-F711-a000-0000-0000-9999";
    const norm = normalizeSgtin(raw);
    assert.equal(norm, TEST_SGTIN);
    assert.equal(isValidSgtin(norm), true);
    assert.equal(maskSgtin(norm), "3014••••9999");

    const fromQr = normalizeSgtin(`EQ01SG${TEST_SGTIN}ABC`);
    assert.equal(fromQr, TEST_SGTIN);
    assert.equal(isValidSgtin("NOT_HEX"), false);
  });

  it("computes SHA-512 CLIENTAUTH matching Node crypto", async () => {
    const webCryptoToken = await buildClientToken(TEST_SGTIN);
    const nodeToken = crypto
      .createHash("sha512")
      .update(`${TEST_SGTIN}jiLpVitHvWnIGD1yo7MA`, "utf-8")
      .digest("hex")
      .toUpperCase();
    assert.equal(webCryptoToken, nodeToken);
  });

  it("validates profile schedules, temperatures, overlaps, and holiday datetimes", () => {
    assert.equal(timeStrToMinutes("00:00"), 0);
    assert.equal(timeStrToMinutes("24:00"), 1440);
    assert.equal(minutesToTimeStr(1440), "24:00");
    assert.equal(roundHalfDegree(21.26), 21.5);
    assert.equal(formatHmipDateTime("2026-12-24T18:30"), "2026_12_24 18:30");

    assert.throws(() => formatHmipDateTime("2026-02-30 10:00"));

    const days = makeBlankWeek();
    days[0].periods = [
      { starttime: "17:00", endtime: "22:00", value: 21.1 },
      { starttime: "06:00", endtime: "08:30", value: 20.4 },
    ];
    const validated = validateProfileDays(days);
    assert.equal(validated[0].periods[0].starttime, "06:00");
    assert.equal(validated[0].periods[0].value, 20.5);
    assert.equal(validated[0].periods[1].value, 21.0);

    days[0].periods = [
      { starttime: "06:00", endtime: "09:00", value: 20.0 },
      { starttime: "08:30", endtime: "11:00", value: 21.0 },
    ];
    assert.throws(() => validateProfileDays(days), /overlapping periods/i);
  });
});

describe("Browser HmipClient Endpoint-Only Protocol Workflow", () => {
  it("runs pairing, state sync, profile update, home modes, and bulk copy without sending hosts", async () => {
    const cloud = makeMockCloud();
    const clientRequests: Array<{ endpoint: string; method: string; body?: string }> = [];

    const client = new HmipClient({
      minRequestSpacingMs: 0,
      transport: async (req) => {
        // Verify frontend NEVER supplies a host/URL in endpoint, headers, or body
        assert.equal(/^https?:/i.test(req.endpoint), false);
        assert.equal(req.endpoint.includes("homematic.com"), false);
        assert.equal(
          Object.values(req.headers).some((v) => v.includes("homematic.com")),
          false
        );
        if (req.body) {
          assert.equal(req.body.includes("homematic.com"), false);
        }
        clientRequests.push({
          endpoint: req.endpoint,
          method: req.method,
          body: req.body,
        });
        return cloud.gatewayTransport(req);
      },
    });

    // Unauthenticated returns cleanly with 0 upstream calls
    const unauth = await client.getHome(null);
    assert.equal(unauth.status.authenticated, false);
    assert.equal(cloud.calls.length, 0);

    // Lookup 418 becomes helpful 400 guidance
    await assert.rejects(
      () => client.lookupUrls(UNPROVISIONED_SGTIN),
      (err: unknown) => err instanceof HttpError && err.statusCode === 400
    );

    // Browser-local pairing workflow
    const startRes = await client.startPairing(TEST_SGTIN, "", "my-browser");
    assert.equal(startRes.status, "waiting_for_button");

    const waitRes = await client.checkPairing(startRes.session_id);
    assert.equal(waitRes.status, "waiting_for_button");

    cloud.setAcknowledged(true);
    const doneRes = await client.checkPairing(startRes.session_id);
    assert.equal(doneRes.status, "completed");
    const creds: AccessPointCredentials = doneRes.credentials!;
    assert.equal(creds.auth_token, TEST_TOKEN);
    assert.equal(creds.rest_url, "");

    // Home state & rooms
    const home = await client.getHome(creds);
    assert.equal(home.status.authenticated, true);
    assert.equal(home.status.home_name, "Berlin");
    assert.equal(home.rooms.length, 2);

    // Profile fetch with metadata skips extra getCurrentState call
    const callsBeforeMeta = cloud.calls.length;
    const prof = await client.getProfile(creds, "room-living", "PROFILE_1", null, {
      profile_name: "Standard",
      profile_id: "p1",
      visible: true,
      enabled: true,
      is_active: true,
    });
    assert.equal(prof.days[0].periods[0].value, 21.0);
    assert.equal(cloud.calls.length - callsBeforeMeta, 1);

    // Update profile with profile_meta skips extra getProfile call
    const updatedDays = makeBlankWeek(18.0);
    updatedDays[0].periods = [{ starttime: "07:00", endtime: "09:00", value: 21.5 }];
    const callsBeforeUpdate = cloud.calls.length;
    const saved = await client.updateProfile(
      creds,
      "room-living",
      "PROFILE_1",
      "Morning",
      updatedDays,
      null,
      { id: "p1", home_id: "home-1", profile_type: "HEATING_COOLING", is_active: true }
    );
    assert.equal(saved.name, "Morning");
    assert.equal(cloud.calls.length - callsBeforeUpdate, 1);

    // Switch home heating mode Automatic -> Eco -> Holiday -> Automatic
    const ecoRes = await client.setHomeHeatingMode(creds, {
      mode: "ECO",
      current_absence_type: "NOT_ABSENT",
    });
    assert.equal(ecoRes.status?.absence_type, "PERMANENT");

    const holidayRes = await client.setHomeHeatingMode(creds, {
      mode: "HOLIDAY",
      current_absence_type: "PERMANENT",
      end_time: "2026-12-24 18:00",
      temperature: 15.2,
    });
    assert.equal(holidayRes.status?.absence_type, "VACATION");
    assert.equal(holidayRes.status?.absence_end_time, "2026_12_24 18:00");

    const autoRes = await client.setHomeHeatingMode(creds, {
      mode: "AUTOMATIC",
      current_absence_type: "VACATION",
    });
    assert.equal(autoRes.status?.absence_type, "NOT_ABSENT");

    // Optimistic room control mode & copy across rooms
    const modeRes = await client.setControlMode(creds, "room-living", "MANUAL");
    assert.equal(modeRes.control_mode, "MANUAL");

    const copyResults = await client.copyProfile(creds, {
      source_group_id: "room-living",
      source_profile_index: "PROFILE_1",
      source_name: "Morning",
      source_days: updatedDays,
      targets: [{ group_id: "room-office", profile_index: "PROFILE_1" }],
      copy_name: true,
      activate_on_target: true,
    });
    assert.equal(copyResults.length, 1);
    assert.equal(copyResults[0].success, true);

    assert.ok(clientRequests.some((r) => r.endpoint === "getHost"));
    assert.ok(clientRequests.some((r) => r.endpoint === "home/getCurrentState"));
  });

  it("retries transient HTTP 429 and caps concurrency per SGTIN", async () => {
    let inFlight = 0;
    let maxInFlight = 0;
    let attempts = 0;
    let firstFailed = false;

    const client = new HmipClient({
      maxConcurrentPerSgtin: 2,
      minRequestSpacingMs: 5,
      retryDelaysMs: [10, 20],
      transport: async (req) => {
        inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);
        attempts += 1;
        await new Promise((r) => setTimeout(r, 10));
        inFlight -= 1;

        if (req.body?.includes('"first"') && !firstFailed) {
          firstFailed = true;
          return {
            status: 429,
            ok: false,
            text: JSON.stringify({ errorCode: "RATE_LIMIT" }),
            retryAfter: null,
          };
        }

        return {
          status: 200,
          ok: true,
          text: JSON.stringify({
            id: "prof-1",
            groupId: "g1",
            homeId: "h1",
            type: "HEATING_COOLING",
            profileDays: {
              MONDAY: { baseValue: 17, periods: [] },
              TUESDAY: { baseValue: 17, periods: [] },
              WEDNESDAY: { baseValue: 17, periods: [] },
              THURSDAY: { baseValue: 17, periods: [] },
              FRIDAY: { baseValue: 17, periods: [] },
              SATURDAY: { baseValue: 17, periods: [] },
              SUNDAY: { baseValue: 17, periods: [] },
            },
          }),
          retryAfter: null,
        };
      },
    });

    const creds: AccessPointCredentials = {
      access_point_id: TEST_SGTIN,
      auth_token: TEST_TOKEN,
      rest_url: "",
    };

    const results = await Promise.all([
      client.getProfile(creds, "first", "PROFILE_1", null, { profile_name: "A" }),
      client.getProfile(creds, "second", "PROFILE_1", null, { profile_name: "B" }),
      client.getProfile(creds, "third", "PROFILE_1", null, { profile_name: "C" }),
      client.getProfile(creds, "fourth", "PROFILE_1", null, { profile_name: "D" }),
    ]);

    assert.equal(results.length, 4);
    assert.ok(maxInFlight <= 2, `Expected max 2 concurrent, saw ${maxInFlight}`);
    assert.equal(attempts, 5);
  });
});
