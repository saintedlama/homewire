import type {
  AbsenceType,
  CopyProfileResultItem,
  CopyTarget,
  HeatingProfileDetail,
  HeatingRoom,
  HomeBundle,
  HomeHeatingMode,
  HomeStatus,
  OptimisticPatchResponse,
  OverviewProfilesResponse,
  OverviewTarget,
  PairingStatusResponse,
  ProfileDay,
  ProfileMetaPayload,
  SetHomeHeatingModeResponse,
  TokenSignInResponse,
} from "./types.ts";
import { getActiveCredentials } from "./utils/credentialsStorage.ts";
import { HmipClient } from "./utils/hmipClient.ts";

export const hmipClient = new HmipClient();

export const api = {
  getStatus: (): Promise<HomeStatus> => hmipClient.getStatus(getActiveCredentials()),
  getHome: (): Promise<HomeBundle> => hmipClient.getHome(getActiveCredentials()),
  setHomeHeatingMode: (payload: {
    mode: HomeHeatingMode;
    current_absence_type?: AbsenceType;
    end_time?: string;
    temperature?: number;
  }): Promise<SetHomeHeatingModeResponse> =>
    hmipClient.setHomeHeatingMode(getActiveCredentials(), payload),
  signInWithToken: (payload: {
    access_point_id: string;
    auth_token: string;
  }): Promise<TokenSignInResponse> =>
    hmipClient.verifyTokenCredentials(payload.access_point_id, payload.auth_token),
  signOut: async (): Promise<HomeStatus> => hmipClient.unauthenticatedStatus(),
  startPairing: (payload: {
    access_point_id: string;
    pin: string;
    device_name: string;
  }): Promise<PairingStatusResponse> =>
    hmipClient.startPairing(payload.access_point_id, payload.pin, payload.device_name),
  checkPairing: (sessionId: string): Promise<PairingStatusResponse> =>
    hmipClient.checkPairing(sessionId),
  refresh: async (): Promise<HomeBundle> => {
    const creds = getActiveCredentials();
    const { state } = await hmipClient.fetchHomeState(creds);
    return {
      status: hmipClient.buildHomeStatusFromState(creds!, state),
      rooms: hmipClient.roomsFromState(state),
    };
  },
  listRooms: (): Promise<HeatingRoom[]> => hmipClient.listRooms(getActiveCredentials()),
  getProfile: (
    groupId: string,
    profileIndex: string,
    meta?: {
      profile_name?: string;
      profile_id?: string;
      visible?: boolean;
      enabled?: boolean;
      is_active?: boolean;
    }
  ): Promise<HeatingProfileDetail> =>
    hmipClient.getProfile(
      getActiveCredentials(),
      groupId,
      profileIndex,
      null,
      meta ?? null
    ),
  getOverviewProfiles: (targets: OverviewTarget[]): Promise<OverviewProfilesResponse> =>
    hmipClient.getOverviewProfiles(getActiveCredentials(), targets),
  updateProfile: (
    groupId: string,
    profileIndex: string,
    payload: {
      name: string | null;
      days: ProfileDay[];
      profile_meta?: ProfileMetaPayload;
    }
  ): Promise<HeatingProfileDetail> =>
    hmipClient.updateProfile(
      getActiveCredentials(),
      groupId,
      profileIndex,
      payload.name,
      payload.days,
      null,
      payload.profile_meta ?? null
    ),
  setActiveProfile: (
    groupId: string,
    profileIndex: string
  ): Promise<OptimisticPatchResponse> =>
    hmipClient.setActiveProfile(getActiveCredentials(), groupId, profileIndex, {
      noRefresh: true,
    }),
  setControlMode: (
    groupId: string,
    controlMode: "AUTOMATIC" | "MANUAL"
  ): Promise<OptimisticPatchResponse> =>
    hmipClient.setControlMode(getActiveCredentials(), groupId, controlMode),
  setSetpoint: (
    groupId: string,
    temperature: number
  ): Promise<OptimisticPatchResponse> =>
    hmipClient.setPointTemperature(getActiveCredentials(), groupId, temperature),
  setBoost: (groupId: string, enable: boolean): Promise<OptimisticPatchResponse> =>
    hmipClient.setBoost(getActiveCredentials(), groupId, enable),
  copyProfile: (payload: {
    source_group_id: string;
    source_profile_index: string;
    source_name?: string;
    source_days?: ProfileDay[];
    targets: CopyTarget[];
    copy_name: boolean;
    activate_on_target: boolean;
  }): Promise<{ results: CopyProfileResultItem[] }> =>
    hmipClient
      .copyProfile(getActiveCredentials(), payload)
      .then((results) => ({ results })),
};
