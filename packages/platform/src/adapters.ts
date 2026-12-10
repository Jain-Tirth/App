/**
 * What the product needs from the device it runs on (spec/14 section 4.2).
 * `packages/core` and the screens depend on these interfaces only; the PWA implements them in
 * `UserWeb/src/platform` and the Expo app in `apps/mobile/src/platform`.
 */

/** Plain key/value storage for non-secret values (language choice, drafts). */
export interface StorageAdapter {
  get(key: string): Promise<string | null>;
  set(key: string, value: string): Promise<void>;
  remove(key: string): Promise<void>;
}

/** Storage for secrets such as the refresh token (Keychain/Keystore on a phone). */
export type SecureStorageAdapter = StorageAdapter;

export type PermissionState = 'granted' | 'denied' | 'default';

export interface PushAdapter {
  requestPermission(): Promise<PermissionState>;
  getToken(): Promise<string | null>;
  /** Returns an unsubscribe function. */
  onTokenRefresh(callback: (token: string) => void): () => void;
}

export interface CapturedPhoto {
  uri: string;
  width: number;
  height: number;
}

export interface CameraAdapter {
  capturePhoto(options: { facing: 'front' | 'back'; quality: number }): Promise<CapturedPhoto>;
}

export interface ShareAdapter {
  share(input: { title?: string; message?: string; url?: string; fileUri?: string }): Promise<void>;
}

export interface DeepLinkAdapter {
  getInitialUrl(): Promise<string | null>;
  /** Returns an unsubscribe function. */
  onUrl(callback: (url: string) => void): () => void;
}

export interface BiometricsAdapter {
  isAvailable(): Promise<boolean>;
  authenticate(reason: string): Promise<boolean>;
}

export interface NetworkAdapter {
  isOnline(): boolean;
  /** Returns an unsubscribe function. */
  subscribe(callback: (online: boolean) => void): () => void;
}

export interface AppUpdateAdapter {
  getVersion(): string;
  promptUpdate(required: boolean): Promise<void>;
}

/** Everything a screen may ask the platform for. Provided once at the root of each app. */
export interface PlatformServices {
  storage: StorageAdapter;
  secureStorage: SecureStorageAdapter;
  push: PushAdapter;
  camera: CameraAdapter;
  share: ShareAdapter;
  deepLinks: DeepLinkAdapter;
  biometrics: BiometricsAdapter;
  network: NetworkAdapter;
  appUpdate: AppUpdateAdapter;
}
