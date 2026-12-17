import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { serialize, deserialize } from 'node:v8';
import { DISCONNECT_GRACE_MS } from './config';
import { forgetLabMember } from './lab';
import type { Room } from './types';
import type { RoomStore } from './store';

const FORMAT = Buffer.from('OPEN-MEETUP-ROOM-1\n');
const MAX_BYTES = 32 * 1024 * 1024;
const MAX_IDLE_MS = 8 * 60 * 60 * 1000;

// One operating-system user and one server process own this directory.
export class LocalRoomRecovery implements RoomStore {
  private room: Room | null = null;
  private readonly snapshot: string;
  private readonly staging: string;
  private readonly key: Buffer;
  readonly discardedRoomId?: string;

  constructor(root: string, now = Date.now()) {
    fs.mkdirSync(root, { recursive: true, mode: 0o700 });
    const stat = fs.lstatSync(root);
    if (!stat.isDirectory() || (process.platform !== 'win32' && (stat.mode & 0o077) !== 0)) {
      throw new Error('ROOM_RECOVERY_DIR must be a private, non-symlink directory (mode 0700).');
    }
    this.snapshot = path.join(root, 'room.enc');
    this.staging = path.join(root, 'room.next');
    fs.rmSync(this.staging, { force: true });
    const keyPath = path.join(root, 'room.key');
    if (!fs.existsSync(keyPath) && !fs.existsSync(this.snapshot)) {
      fs.writeFileSync(keyPath, randomBytes(32), { flag: 'wx', mode: 0o600, flush: true });
    }
    this.key = this.readPrivateFile(keyPath, 32);
    if (this.key.length !== 32) throw new Error('Local room recovery key is invalid.');
    if (!fs.existsSync(this.snapshot)) return;

    const blob = this.readPrivateFile(this.snapshot, MAX_BYTES);
    if (!blob.subarray(0, FORMAT.length).equals(FORMAT) || blob.length <= FORMAT.length + 28) {
      throw new Error('Local room snapshot uses an unsupported format.');
    }
    const decipher = createDecipheriv(
      'aes-256-gcm',
      this.key,
      blob.subarray(FORMAT.length, FORMAT.length + 12),
    );
    decipher.setAAD(FORMAT);
    decipher.setAuthTag(blob.subarray(FORMAT.length + 12, FORMAT.length + 28));
    const { savedAt, room } = deserialize(
      Buffer.concat([decipher.update(blob.subarray(FORMAT.length + 28)), decipher.final()]),
    ) as { savedAt: number; room: Room };
    if (
      !Number.isFinite(savedAt) ||
      !room ||
      !(room.participants instanceof Map) ||
      !(room.pageContents instanceof Map) ||
      typeof room.id !== 'string' ||
      room.participants.get(room.hostId)?.role !== 'host' ||
      (room.lab && (!(room.lab.missions instanceof Map) || !(room.lab.helpers instanceof Set)))
    ) {
      throw new Error('Local room snapshot is incomplete.');
    }
    if (savedAt > now || now - savedAt >= MAX_IDLE_MS || room.status !== 'active') {
      this.discardedRoomId = room.id;
      this.clearAll();
      return;
    }
    // Connections from the dead process are not live. Preserve ids, room state and
    // existing tickets, but give previously online attendees a normal reconnect window.
    for (const participant of room.participants.values()) {
      if (!participant.online && savedAt - participant.lastSeenAt > DISCONNECT_GRACE_MS) {
        forgetLabMember(room.lab, participant.userId);
        room.participants.delete(participant.userId);
        continue;
      }
      participant.lastSeenAt = now;
      participant.online = false;
      participant.socketId = null;
    }
    if (!room.participants.has(room.hostId)) {
      this.discardedRoomId = room.id;
      this.clearAll();
      return;
    }
    this.room = room;
  }

  private readPrivateFile(filename: string, limit: number): Buffer {
    const stat = fs.lstatSync(filename);
    if (!stat.isFile() || stat.size > limit || (process.platform !== 'win32' && (stat.mode & 0o077) !== 0)) {
      throw new Error('Local room recovery file is unsafe or exceeds its limit.');
    }
    return fs.readFileSync(filename);
  }

  loadRoom(): Room | null {
    return this.room;
  }

  saveRoom(room: Room): void {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.key, iv);
    cipher.setAAD(FORMAT);
    const ciphertext = Buffer.concat([
      cipher.update(serialize({ savedAt: Date.now(), room })),
      cipher.final(),
    ]);
    const blob = Buffer.concat([FORMAT, iv, cipher.getAuthTag(), ciphertext]);
    if (blob.length > MAX_BYTES) throw new Error('Active room exceeds the recovery storage limit.');
    try {
      fs.writeFileSync(this.staging, blob, { flag: 'wx', mode: 0o600, flush: true });
      fs.renameSync(this.staging, this.snapshot);
    } catch (error) {
      fs.rmSync(this.staging, { force: true });
      throw error;
    }
    this.room = room;
  }

  clearAll(): void {
    fs.rmSync(this.snapshot, { force: true });
    this.room = null;
  }
}
