export interface Period {
  starttime: string;
  endtime: string;
  value: number;
}

export interface ProfileDay {
  day_index: number;
  day_name: string;
  base_value: number;
  periods: Period[];
}

export interface HeatingProfileSummary {
  id: string;
  group_id: string;
  index: string;
  name: string;
  display_name: string;
  visible: boolean;
  enabled: boolean;
  is_active: boolean;
  is_cooling: boolean;
}

export interface HeatingProfileDetail extends HeatingProfileSummary {
  home_id: string;
  profile_type: string;
  days: ProfileDay[];
}

export interface DeviceSummary {
  id: string;
  label: string;
  device_type: string;
  low_bat: boolean;
  unreach: boolean;
}

export interface HeatingRoom {
  id: string;
  label: string;
  meta_group_label: string | null;
  actual_temperature: number | null;
  set_point_temperature: number | null;
  min_temperature: number;
  max_temperature: number;
  humidity: number | null;
  valve_position: number | null;
  window_state: string | null;
  control_mode: "AUTOMATIC" | "MANUAL" | "ECO" | string;
  boost_mode: boolean;
  boost_duration: number;
  cooling: boolean;
  cooling_allowed: boolean;
  low_bat: boolean;
  unreach: boolean;
  duty_cycle: boolean;
  active_profile_index: string | null;
  profiles: HeatingProfileSummary[];
  devices: DeviceSummary[];
}

export interface AccessPointCredentials {
  access_point_id: string;
  auth_token: string;
  rest_url?: string;
}

export type AbsenceType =
  | "NOT_ABSENT"
  | "PERMANENT"
  | "PERIOD"
  | "VACATION"
  | "PARTY"
  | string;

export type HomeHeatingMode = "AUTOMATIC" | "ECO" | "HOLIDAY";

export interface HomeStatus {
  authenticated: boolean;
  connected: boolean;
  access_point_id: string | null;
  rest_url?: string | null;
  home_name: string | null;
  duty_cycle: number | null;
  carrier_sense: number | null;
  absence_active: boolean;
  absence_type: AbsenceType;
  absence_end_time: string | null;
  eco_temperature: number | null;
  last_synced_at: string | null;
  error: string | null;
}

export interface HomeBundle {
  status: HomeStatus;
  rooms: HeatingRoom[];
}

export interface SetHomeHeatingModeResponse {
  ok: boolean;
  mode: HomeHeatingMode;
  status?: HomeStatus;
  rooms?: HeatingRoom[];
  absence_type?: AbsenceType;
  absence_end_time?: string | null;
  absence_active?: boolean;
}

export interface TokenSignInResponse {
  status: HomeStatus;
  rooms?: HeatingRoom[];
  credentials: AccessPointCredentials;
}

export interface OptimisticPatchResponse {
  ok: boolean;
  id: string;
  active_profile_index?: string;
  control_mode?: string;
  set_point_temperature?: number;
  boost_mode?: boolean;
}

export interface ProfileMetaPayload {
  id: string;
  home_id: string;
  profile_type: string;
  visible?: boolean;
  enabled?: boolean;
  is_active?: boolean;
}

export interface OverviewTarget {
  group_id: string;
  profile_index: string;
  profile_name?: string;
  profile_id?: string;
  visible?: boolean;
  enabled?: boolean;
  is_active?: boolean;
}

export interface OverviewProfilesResponse {
  profiles: Record<string, HeatingProfileDetail | null>;
  errors: Record<string, string>;
}

export interface ScheduleTemplate {
  id: string;
  name: string;
  description: string;
  days: ProfileDay[];
  created_at: string | null;
}

export interface CopyTarget {
  group_id: string;
  profile_index: string;
}

export interface CopyProfileResultItem {
  group_id: string;
  room_label: string;
  profile_index: string;
  success: boolean;
  error: string | null;
}

export interface PairingStatusResponse {
  session_id: string;
  status: "waiting_for_button" | "completed" | "invalid_pin" | "assignment_locked" | "error";
  message: string;
  access_point_id: string | null;
  credentials: AccessPointCredentials | null;
}
