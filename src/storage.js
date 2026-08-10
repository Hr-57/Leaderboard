// Durable JSON storage abstraction, behind one small interface:
//   getJSON(key)      -> parsed object, or null if the key doesn't exist yet
//   putJSON(key, obj) -> writes the object, overwriting any previous value
//
// Two backends:
//  - SpacesStore: DigitalOcean Spaces (S3-compatible) via @aws-sdk/client-s3.
//    Used when SPACES_KEY, SPACES_SECRET, SPACES_BUCKET, SPACES_REGION, and
//    SPACES_ENDPOINT are all set.
//  - DiskStore: writes JSON files under ./data/. Fallback for local dev when
//    the Spaces env vars are absent. This is what App Platform's ephemeral
//    filesystem loses on every redeploy/restart - not a substitute for Spaces
//    in production.
//
// The backend is picked once, at first use, based on env presence, and
// logged (never logs secret values).

import fs from 'node:fs';
import path from 'node:path';
import { S3Client, GetObjectCommand, PutObjectCommand } from '@aws-sdk/client-s3';

const DATA_DIR = path.join(process.cwd(), 'data');

class DiskStore {
  constructor() {
    this.name = 'disk';
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }

  async getJSON(key) {
    const file = path.join(DATA_DIR, key);
    try {
      if (!fs.existsSync(file)) return null;
      return JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch (err) {
      console.warn(`[storage:disk] failed to read ${key}: ${err.message}`);
      return null;
    }
  }

  async putJSON(key, obj) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    const file = path.join(DATA_DIR, key);
    fs.writeFileSync(file, JSON.stringify(obj), 'utf8');
  }
}

class SpacesStore {
  constructor({ key, secret, bucket, region, endpoint }) {
    this.name = 'spaces';
    this.bucket = bucket;
    this.client = new S3Client({
      region,
      endpoint,
      credentials: { accessKeyId: key, secretAccessKey: secret },
    });
  }

  async _streamToString(stream) {
    const chunks = [];
    for await (const chunk of stream) {
      chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk);
    }
    return Buffer.concat(chunks).toString('utf8');
  }

  async getJSON(key) {
    try {
      const res = await this.client.send(new GetObjectCommand({ Bucket: this.bucket, Key: key }));
      const raw = await this._streamToString(res.Body);
      return JSON.parse(raw);
    } catch (err) {
      const status = err && err.$metadata && err.$metadata.httpStatusCode;
      if (err.name === 'NoSuchKey' || status === 404) return null;
      console.warn(`[storage:spaces] failed to read ${key}: ${err.message}`);
      return null;
    }
  }

  async putJSON(key, obj) {
    await this.client.send(
      new PutObjectCommand({
        Bucket: this.bucket,
        Key: key,
        Body: JSON.stringify(obj),
        ContentType: 'application/json',
      })
    );
  }
}

let singleton = null;

/** Returns the process-wide storage backend, creating it on first call. */
export function getStorage() {
  if (singleton) return singleton;

  const { SPACES_KEY, SPACES_SECRET, SPACES_BUCKET, SPACES_REGION, SPACES_ENDPOINT } = process.env;
  const spacesConfigured = Boolean(SPACES_KEY && SPACES_SECRET && SPACES_BUCKET && SPACES_REGION && SPACES_ENDPOINT);

  if (spacesConfigured) {
    singleton = new SpacesStore({
      key: SPACES_KEY,
      secret: SPACES_SECRET,
      bucket: SPACES_BUCKET,
      region: SPACES_REGION,
      endpoint: SPACES_ENDPOINT,
    });
    console.log(`[storage] using DigitalOcean Spaces backend (bucket: ${SPACES_BUCKET}, region: ${SPACES_REGION})`);
  } else {
    singleton = new DiskStore();
    console.log('[storage] SPACES_* env vars not fully set - using local disk backend (./data). Not durable on DO App Platform.');
  }

  return singleton;
}
