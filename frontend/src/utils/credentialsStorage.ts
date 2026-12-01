import type { AccessPointCredentials } from "../types";

export const CREDENTIALS_STORAGE_KEY = "homewire.credentials.v1";
export const PASSKEY_VAULT_KEY = "homewire.passkey_vault.v1";

const HKDF_INFO = new TextEncoder().encode("homewire:passkey-vault:v1");

interface PasskeyVaultEnvelope {
  version: 1;
  credential_id: string;
  masked_sgtin: string;
  prf_salt: string;
  iv: string;
  ciphertext: string;
  updated_at: string;
}

interface PrfExtensionOutput {
  prf?: {
    enabled?: boolean;
    results?: {
      first?: ArrayBuffer | ArrayBufferView;
    };
  };
}

let activeCredentials: AccessPointCredentials | null = null;

export function getActiveCredentials(): AccessPointCredentials | null {
  return activeCredentials;
}

export function setActiveCredentials(creds: AccessPointCredentials | null): void {
  activeCredentials = creds ? { ...creds } : null;
}

export function maskSgtin(sgtin: string): string {
  const clean = sgtin.replace(/[-\s:]/g, "").toUpperCase();
  if (clean.length <= 8) return clean;
  return `${clean.slice(0, 4)}••••${clean.slice(-4)}`;
}

export function isIpHostname(): boolean {
  if (typeof window === "undefined") return false;
  const h = window.location.hostname;
  return /^\d{1,3}(\.\d{1,3}){3}$/.test(h) || h.includes(":");
}

export function getLocalhostUrl(): string | null {
  if (typeof window === "undefined") return null;
  try {
    const u = new URL(window.location.href);
    u.hostname = "localhost";
    return u.toString();
  } catch {
    return null;
  }
}

export function isWebAuthnSupported(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.PublicKeyCredential === "function" &&
    typeof window.navigator?.credentials?.create === "function" &&
    typeof window.crypto?.subtle !== "undefined"
  );
}

export function canUsePasskey(): boolean {
  return isWebAuthnSupported() && !isIpHostname();
}

export function loadStoredCredentials(): AccessPointCredentials | null {
  if (typeof window === "undefined") return null;
  const raw = window.localStorage.getItem(CREDENTIALS_STORAGE_KEY);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<AccessPointCredentials>;
    if (
      typeof parsed?.access_point_id === "string" &&
      typeof parsed?.auth_token === "string" &&
      parsed.access_point_id.trim() &&
      parsed.auth_token.trim()
    ) {
      return {
        access_point_id: parsed.access_point_id.trim(),
        auth_token: parsed.auth_token.trim(),
        rest_url: typeof parsed.rest_url === "string" ? parsed.rest_url : "",
      };
    }
    return null;
  } catch {
    return null;
  }
}

export function saveStoredCredentials(creds: AccessPointCredentials): void {
  const normalized: AccessPointCredentials = {
    access_point_id: creds.access_point_id.trim(),
    auth_token: creds.auth_token.trim(),
    rest_url: typeof creds.rest_url === "string" ? creds.rest_url : "",
  };
  setActiveCredentials(normalized);
  if (typeof window !== "undefined") {
    window.localStorage.setItem(
      CREDENTIALS_STORAGE_KEY,
      JSON.stringify(normalized)
    );
    window.localStorage.removeItem(PASSKEY_VAULT_KEY);
  }
}

export function clearStoredCredentials(): void {
  setActiveCredentials(null);
  if (typeof window !== "undefined") {
    window.localStorage.removeItem(CREDENTIALS_STORAGE_KEY);
    window.localStorage.removeItem(PASSKEY_VAULT_KEY);
  }
}

export function lockPasskeySession(): void {
  setActiveCredentials(null);
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return window.btoa(binary);
}

function bytesToBase64Url(bytes: Uint8Array): string {
  return bytesToBase64(bytes)
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "");
}

function base64ToBytes(b64: string): Uint8Array<ArrayBuffer> {
  const binary = window.atob(b64);
  const buffer = new ArrayBuffer(binary.length);
  const bytes = new Uint8Array(buffer);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function base64UrlToBytes(b64url: string): Uint8Array<ArrayBuffer> {
  const padLen = (4 - (b64url.length % 4)) % 4;
  const b64 = b64url.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat(padLen);
  return base64ToBytes(b64);
}

function toArrayBufferBytes(viewOrBuf: ArrayBuffer | ArrayBufferView): Uint8Array<ArrayBuffer> {
  const src =
    viewOrBuf instanceof ArrayBuffer
      ? new Uint8Array(viewOrBuf)
      : new Uint8Array(viewOrBuf.buffer, viewOrBuf.byteOffset, viewOrBuf.byteLength);
  const copy = new Uint8Array(new ArrayBuffer(src.byteLength));
  copy.set(src);
  return copy;
}

async function derivePasskeyAesKey(
  prfOutput: Uint8Array<ArrayBuffer>,
  prfSalt: Uint8Array<ArrayBuffer>,
  usages: KeyUsage[]
): Promise<CryptoKey> {
  const subtle = window.crypto.subtle;
  const hkdfKey = await subtle.importKey("raw", prfOutput, "HKDF", false, [
    "deriveKey",
  ]);
  return subtle.deriveKey(
    {
      name: "HKDF",
      hash: "SHA-256",
      salt: prfSalt,
      info: HKDF_INFO,
    },
    hkdfKey,
    { name: "AES-GCM", length: 256 },
    false,
    usages
  );
}

function readPasskeyEnvelope(): PasskeyVaultEnvelope | null {
  if (typeof window === "undefined") return null;
  const raw = window.localStorage.getItem(PASSKEY_VAULT_KEY);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<PasskeyVaultEnvelope>;
    if (
      parsed?.version === 1 &&
      typeof parsed.credential_id === "string" &&
      typeof parsed.masked_sgtin === "string" &&
      typeof parsed.prf_salt === "string" &&
      typeof parsed.iv === "string" &&
      typeof parsed.ciphertext === "string"
    ) {
      return parsed as PasskeyVaultEnvelope;
    }
    return null;
  } catch {
    return null;
  }
}

export function hasPasskeyVault(): boolean {
  return readPasskeyEnvelope() !== null;
}

export function getPasskeyVaultHint(): { masked_sgtin: string; updated_at?: string } | null {
  const env = readPasskeyEnvelope();
  if (!env) return null;
  return {
    masked_sgtin: env.masked_sgtin,
    updated_at: env.updated_at,
  };
}

function assertPasskeyEnvironment(): void {
  if (!isWebAuthnSupported()) {
    throw new Error(
      "WebAuthn Passkeys are not supported in this browser context."
    );
  }
  if (isIpHostname()) {
    throw new Error(
      "Passkeys require opening Homewire on http://localhost instead of an IP address like 127.0.0.1."
    );
  }
}

function friendlyWebAuthnError(err: unknown, fallback: string): Error {
  if (err instanceof DOMException) {
    if (err.name === "NotAllowedError") {
      return new Error("Passkey prompt was cancelled or timed out.");
    }
    if (err.name === "SecurityError") {
      return new Error(
        "Passkey rejected for this origin. Ensure you opened the app via http://localhost (not 127.0.0.1)."
      );
    }
  }
  return err instanceof Error ? err : new Error(fallback);
}

export async function enablePasskeyLock(
  creds: AccessPointCredentials
): Promise<void> {
  assertPasskeyEnvironment();

  const normalized: AccessPointCredentials = {
    access_point_id: creds.access_point_id.trim(),
    auth_token: creds.auth_token.trim(),
    rest_url: typeof creds.rest_url === "string" ? creds.rest_url : "",
  };

  const challenge = new Uint8Array(new ArrayBuffer(32));
  const userId = new Uint8Array(new ArrayBuffer(16));
  const prfSalt = new Uint8Array(new ArrayBuffer(32));
  window.crypto.getRandomValues(challenge);
  window.crypto.getRandomValues(userId);
  window.crypto.getRandomValues(prfSalt);

  const masked = maskSgtin(normalized.access_point_id);
  let created: Credential | null;
  try {
    created = await navigator.credentials.create({
      publicKey: {
        challenge,
        rp: {
          name: "Homewire",
          id: window.location.hostname,
        },
        user: {
          id: userId,
          name: masked,
          displayName: `Homematic IP (${masked})`,
        },
        pubKeyCredParams: [
          { type: "public-key", alg: -7 },
          { type: "public-key", alg: -257 },
        ],
        authenticatorSelection: {
          residentKey: "preferred",
          userVerification: "required",
        },
        timeout: 60000,
        extensions: {
          prf: {
            eval: {
              first: prfSalt,
            },
          },
        } as unknown as AuthenticationExtensionsClientInputs,
      },
    });
  } catch (err) {
    throw friendlyWebAuthnError(err, "Failed to create passkey.");
  }

  if (!created || created.type !== "public-key") {
    throw new Error("Browser did not return a public-key passkey credential.");
  }

  const pkCred = created as PublicKeyCredential;
  const rawIdBytes = toArrayBufferBytes(pkCred.rawId);
  const createExt = (pkCred.getClientExtensionResults() as PrfExtensionOutput).prf;

  let prfRaw = createExt?.results?.first;
  if (!prfRaw && createExt?.enabled) {
    const getChallenge = new Uint8Array(new ArrayBuffer(32));
    window.crypto.getRandomValues(getChallenge);
    let assertion: Credential | null;
    try {
      assertion = await navigator.credentials.get({
        publicKey: {
          challenge: getChallenge,
          rpId: window.location.hostname,
          allowCredentials: [{ id: rawIdBytes, type: "public-key" }],
          userVerification: "required",
          timeout: 60000,
          extensions: {
            prf: {
              eval: {
                first: prfSalt,
              },
            },
          } as unknown as AuthenticationExtensionsClientInputs,
        },
      });
    } catch (err) {
      throw friendlyWebAuthnError(err, "Failed verifying passkey PRF output.");
    }
    if (assertion && assertion.type === "public-key") {
      const getExt = (
        (assertion as PublicKeyCredential).getClientExtensionResults() as PrfExtensionOutput
      ).prf;
      prfRaw = getExt?.results?.first;
    }
  }

  if (!prfRaw) {
    throw new Error(
      "This browser or authenticator does not support the WebAuthn PRF encryption extension. Your credentials remain stored in localStorage."
    );
  }

  const prfBytes = toArrayBufferBytes(prfRaw);
  const aesKey = await derivePasskeyAesKey(prfBytes, prfSalt, ["encrypt"]);
  const iv = new Uint8Array(new ArrayBuffer(12));
  window.crypto.getRandomValues(iv);

  const plaintext = new TextEncoder().encode(JSON.stringify(normalized));
  const encryptedBuffer = await window.crypto.subtle.encrypt(
    { name: "AES-GCM", iv },
    aesKey,
    plaintext
  );

  const envelope: PasskeyVaultEnvelope = {
    version: 1,
    credential_id: bytesToBase64Url(rawIdBytes),
    masked_sgtin: masked,
    prf_salt: bytesToBase64(prfSalt),
    iv: bytesToBase64(iv),
    ciphertext: bytesToBase64(new Uint8Array(encryptedBuffer)),
    updated_at: new Date().toISOString(),
  };

  window.localStorage.setItem(PASSKEY_VAULT_KEY, JSON.stringify(envelope));
  window.localStorage.removeItem(CREDENTIALS_STORAGE_KEY);
  setActiveCredentials(normalized);
}

export async function unlockPasskeyVault(): Promise<AccessPointCredentials> {
  assertPasskeyEnvironment();
  const env = readPasskeyEnvelope();
  if (!env) {
    throw new Error("No passkey-protected credentials found in this browser.");
  }

  const challenge = new Uint8Array(new ArrayBuffer(32));
  window.crypto.getRandomValues(challenge);
  const credentialId = base64UrlToBytes(env.credential_id);
  const prfSalt = base64ToBytes(env.prf_salt);

  let assertion: Credential | null;
  try {
    assertion = await navigator.credentials.get({
      publicKey: {
        challenge,
        rpId: window.location.hostname,
        allowCredentials: [{ id: credentialId, type: "public-key" }],
        userVerification: "required",
        timeout: 60000,
        extensions: {
          prf: {
            eval: {
              first: prfSalt,
            },
          },
        } as unknown as AuthenticationExtensionsClientInputs,
      },
    });
  } catch (err) {
    throw friendlyWebAuthnError(err, "Passkey unlock failed.");
  }

  if (!assertion || assertion.type !== "public-key") {
    throw new Error("Passkey verification did not return a credential.");
  }

  const prfRaw = (
    (assertion as PublicKeyCredential).getClientExtensionResults() as PrfExtensionOutput
  ).prf?.results?.first;

  if (!prfRaw) {
    throw new Error("Passkey did not return PRF decryption material.");
  }

  const prfBytes = toArrayBufferBytes(prfRaw);
  const aesKey = await derivePasskeyAesKey(prfBytes, prfSalt, ["decrypt"]);
  const iv = base64ToBytes(env.iv);
  const ciphertext = base64ToBytes(env.ciphertext);

  let plainBuffer: ArrayBuffer;
  try {
    plainBuffer = await window.crypto.subtle.decrypt(
      { name: "AES-GCM", iv },
      aesKey,
      ciphertext
    );
  } catch {
    throw new Error(
      "Could not decrypt credentials with this passkey. If you replaced your passkey, click Forget and sign in again."
    );
  }

  const parsed = JSON.parse(
    new TextDecoder().decode(plainBuffer)
  ) as Partial<AccessPointCredentials>;

  if (
    typeof parsed?.access_point_id !== "string" ||
    typeof parsed?.auth_token !== "string" ||
    !parsed.access_point_id ||
    !parsed.auth_token
  ) {
    throw new Error("Passkey vault payload is incomplete.");
  }

  const creds: AccessPointCredentials = {
    access_point_id: parsed.access_point_id,
    auth_token: parsed.auth_token,
    rest_url: typeof parsed.rest_url === "string" ? parsed.rest_url : "",
  };
  setActiveCredentials(creds);
  return creds;
}
