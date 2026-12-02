import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import type { SupabaseClient } from '@supabase/supabase-js';
import { getUserSyncRecord, hashPassword, recordLocalAuthEvent } from '../server/db';
import {
  resolveSupabaseConfig,
  syncAuthEventToSupabase,
  syncDriverAccountToSupabase,
  syncTripPlanToSupabase,
} from '../server/supabase';

test('resolveSupabaseConfig validates HTTPS Supabase URLs and resolves project IDs safely', () => {
  const fromProjectId = resolveSupabaseConfig({
    SUPABASE_PROJECT_ID: 'demo_proj_123',
    SUPABASE_PUBLISHABLE_KEY: 'pub_test',
    SUPABASE_SERVICE_ROLE_KEY: 'sec_test',
  });
  assert.equal(fromProjectId.url, 'https://demoproj123.supabase.co');
  assert.equal(fromProjectId.configured, true);
  assert.equal(fromProjectId.hasServiceRole, true);

  const rejectedInsecure = resolveSupabaseConfig({
    SUPABASE_URL: 'http://127.0.0.1:54321',
    SUPABASE_SERVICE_ROLE_KEY: 'sec_test',
  });
  assert.equal(rejectedInsecure.url, '');
  assert.equal(rejectedInsecure.configured, false);

  const rejectedExternal = resolveSupabaseConfig({
    SUPABASE_URL: 'https://evil.example.com',
    SUPABASE_SERVICE_ROLE_KEY: 'sec_test',
  });
  assert.equal(rejectedExternal.url, '');
  assert.equal(rejectedExternal.configured, false);
});

test('Supabase sync helpers gracefully return synced=false when unconfigured', async () => {
  const res = await syncDriverAccountToSupabase(
    {
      localUserId: 1,
      driverName: 'Test Driver',
      email: 'test@example.com',
      passwordHash: 'salt:hash',
      role: 'driver',
      phone: null,
      preferredLang: 'en',
      lastLoginAt: null,
      lastLogoutAt: null,
      createdAt: '2026-12-02T00:00:00Z',
    },
    null
  );
  assert.equal(res.synced, false);
});

test('Supabase sync writes driver profile (hashed password), login/logout events, and trip plans', async () => {
  const recordedOps: Array<{ table: string; op: string; payload: unknown }> = [];

  const mockClient = {
    from(table: string) {
      return {
        upsert(payload: unknown) {
          recordedOps.push({ table, op: 'upsert', payload });
          return Promise.resolve({ error: null });
        },
        insert(payload: unknown) {
          recordedOps.push({ table, op: 'insert', payload });
          return Promise.resolve({ error: null });
        },
        update(payload: unknown) {
          return {
            eq(col: string, val: unknown) {
              recordedOps.push({ table, op: `update:${col}=${String(val)}`, payload });
              return Promise.resolve({ error: null });
            },
          };
        },
      };
    },
  } as unknown as SupabaseClient;

  const accRes = await syncDriverAccountToSupabase(
    {
      localUserId: 7,
      driverName: 'Hemanth Driver',
      email: 'hemanth@example.com',
      passwordHash: hashPassword('Driver@123'),
      role: 'driver',
      phone: '+919999999999',
      preferredLang: 'en',
      lastLoginAt: '2026-12-02T06:00:00Z',
      lastLogoutAt: null,
      createdAt: '2026-12-02T05:55:00Z',
    },
    mockClient
  );
  assert.equal(accRes.synced, true);

  const loginRes = await syncAuthEventToSupabase(
    {
      localUserId: 7,
      driverName: 'Hemanth Driver',
      email: 'hemanth@example.com',
      role: 'driver',
      eventType: 'login',
      portal: 'driver',
      eventAt: '2026-12-02T06:00:00Z',
    },
    mockClient
  );
  assert.equal(loginRes.synced, true);

  const logoutRes = await syncAuthEventToSupabase(
    {
      localUserId: 7,
      driverName: 'Hemanth Driver',
      email: 'hemanth@example.com',
      role: 'driver',
      eventType: 'logout',
      portal: 'driver',
      eventAt: '2026-12-02T07:15:00Z',
    },
    mockClient
  );
  assert.equal(logoutRes.synced, true);

  const tripRes = await syncTripPlanToSupabase(
    {
      localTripId: 42,
      localUserId: 7,
      driverName: 'Hemanth Driver',
      driverEmail: 'hemanth@example.com',
      originName: 'Bengaluru',
      originLat: 12.9716,
      originLng: 77.5946,
      destinationName: 'Mysuru',
      destinationLat: 12.2958,
      destinationLng: 76.6394,
      weatherCondition: 'Clear',
      routeLabel: 'Lower Estimated Risk Route',
      distanceKm: 145.2,
      durationMin: 170,
      riskScore: 22,
      hazardCount: 3,
      status: 'active',
      plannedAt: '2026-12-02T06:05:00Z',
      startedAt: '2026-12-02T06:06:00Z',
    },
    mockClient
  );
  assert.equal(tripRes.synced, true);

  assert.equal(recordedOps[0].table, 'driver_accounts');
  assert.equal((recordedOps[0].payload as Record<string, unknown>).driver_name, 'Hemanth Driver');
  assert.ok(
    String((recordedOps[0].payload as Record<string, unknown>).password_hash).includes(':')
  );
  assert.equal(recordedOps[1].table, 'driver_auth_logs');
  assert.equal((recordedOps[1].payload as Record<string, unknown>).event_type, 'login');
  assert.equal(recordedOps[3].table, 'driver_auth_logs');
  assert.equal((recordedOps[3].payload as Record<string, unknown>).event_type, 'logout');
  assert.equal(recordedOps[5].table, 'driver_trip_plans');
  assert.equal((recordedOps[5].payload as Record<string, unknown>).destination_name, 'Mysuru');
});

test('recordLocalAuthEvent stores login and logout timestamps on SQLite users & auth_events', () => {
  const db = new DatabaseSync(':memory:');
  db.exec(`
    CREATE TABLE users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      email TEXT NOT NULL UNIQUE,
      phone TEXT,
      password_hash TEXT NOT NULL,
      role TEXT NOT NULL,
      preferred_lang TEXT NOT NULL DEFAULT 'en',
      last_login_at TEXT,
      last_logout_at TEXT,
      created_at TEXT NOT NULL
    );
    CREATE TABLE auth_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER,
      driver_name TEXT NOT NULL,
      email TEXT NOT NULL,
      role TEXT NOT NULL,
      event_type TEXT NOT NULL,
      portal TEXT NOT NULL,
      event_at TEXT NOT NULL
    );
  `);

  db.prepare(
    `INSERT INTO users (name, email, password_hash, role, created_at)
     VALUES (?, ?, ?, 'driver', ?)`
  ).run('Arjun', 'arjun@example.com', hashPassword('Pass@123'), '2026-12-02T00:00:00Z');

  recordLocalAuthEvent(db, {
    userId: 1,
    driverName: 'Arjun',
    email: 'arjun@example.com',
    role: 'driver',
    eventType: 'login',
    eventAt: '2026-12-02T08:00:00Z',
  });
  recordLocalAuthEvent(db, {
    userId: 1,
    driverName: 'Arjun',
    email: 'arjun@example.com',
    role: 'driver',
    eventType: 'logout',
    eventAt: '2026-12-02T09:30:00Z',
  });

  const syncRow = getUserSyncRecord(db, 1);
  assert.ok(syncRow);
  assert.equal(syncRow.lastLoginAt, '2026-12-02T08:00:00Z');
  assert.equal(syncRow.lastLogoutAt, '2026-12-02T09:30:00Z');

  const events = db.prepare('SELECT event_type, event_at FROM auth_events ORDER BY id ASC').all() as Array<{
    event_type: string;
    event_at: string;
  }>;
  assert.equal(events.length, 2);
  assert.equal(events[0].event_type, 'login');
  assert.equal(events[1].event_type, 'logout');
});
