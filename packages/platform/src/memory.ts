import type { SecureStorageAdapter, StorageAdapter } from './adapters';

/** In-memory storage: used by tests and as the fallback when a device blocks real storage. */
export class MemoryStorage implements StorageAdapter, SecureStorageAdapter {
  private readonly values = new Map<string, string>();

  async get(key: string): Promise<string | null> {
    return this.values.get(key) ?? null;
  }

  async set(key: string, value: string): Promise<void> {
    this.values.set(key, value);
  }

  async remove(key: string): Promise<void> {
    this.values.delete(key);
  }
}
