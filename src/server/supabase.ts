import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import type { UserSyncRecord } from './db';

export interface SupabaseConfig {
  url: string;
  publishableKey: string;
  serviceRoleKey: string;
  configured: boolean;
  hasServiceRole: boolean;
}

export interface SupabaseSyncResult {
  synced: boolean;
  reason?: string;
}

export interface SupabaseAuthEventPayload {
  localUserId: number;
  driverName: string;
  email: string;
  role: 'driver' | 'admin';
  eventType: 'register' | 'login' | 'logout';
  portal: 'driver' | 'admin';
  eventAt: string;
}

export interface SupabaseTripPlanPayload {
  localTripId?: number | null;
  localUserId?: number | null;
  driverName?: string | null;
  driverEmail?: string | null;
  originName: string;
  originLat: number;
  originLng: number;
  destinationName: string;
  destinationLat: number;
  destinationLng: number;
  weatherCondition?: string;
  routeLabel: string;
  distanceKm: number;
  durationMin: number;
  riskScore: number;
  hazardCount: number;
  status: 'planned' | 'active' | 'completed' | 'cancelled';
  plannedAt: string;
  startedAt?: string | null;
  endedAt?: string | null;
}

function isAllowedSupabaseUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:') return false;
    const host = parsed.hostname.toLowerCase();
    return host.endsWith('.supabase.co') || host.endsWith('.supabase.in');
  } catch {
    return false;
  }
}

export function resolveSupabaseConfig(
  env: Record<string, string | undefined> = process.env
): SupabaseConfig {
  const projectId = (env.SUPABASE_PROJECT_ID || '').trim().replace(/[^a-z0-9-]/gi, '');
  const rawUrl = (env.SUPABASE_URL || (projectId ? `https://${projectId}.supabase.co` : '')).trim();
  const validUrl = rawUrl && isAllowedSupabaseUrl(rawUrl) ? rawUrl.replace(/\/+$/, '') : '';
  const serviceRoleKey = (env.SUPABASE_SERVICE_ROLE_KEY || env.SUPABASE_SECRET_KEY || '').trim();
  const publishableKey = (env.SUPABASE_PUBLISHABLE_KEY || env.SUPABASE_ANON_KEY || '').trim();

  return {
    url: validUrl,
    publishableKey,
    serviceRoleKey,
    configured: Boolean(validUrl && (serviceRoleKey || publishableKey)),
    hasServiceRole: Boolean(validUrl && serviceRoleKey),
  };
}

let cachedServiceClient: SupabaseClient | null = null;
let cachedServiceSignature = '';

export function getSupabaseServiceClient(
  env: Record<string, string | undefined> = process.env
): SupabaseClient | null {
  const cfg = resolveSupabaseConfig(env);
  if (!cfg.hasServiceRole) return null;

  const sig = `${cfg.url}|${cfg.serviceRoleKey}`;
  if (!cachedServiceClient || cachedServiceSignature !== sig) {
    cachedServiceClient = createClient(cfg.url, cfg.serviceRoleKey, {
      auth: {
        persistSession: false,
        autoRefreshToken: false,
      },
    });
    cachedServiceSignature = sig;
  }
  return cachedServiceClient;
}

export function getSupabasePublicClient(
  env: Record<string, string | undefined> = process.env
): SupabaseClient | null {
  const cfg = resolveSupabaseConfig(env);
  if (!cfg.url || !cfg.publishableKey) return null;
  return createClient(cfg.url, cfg.publishableKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
    },
  });
}

export async function syncDriverAccountToSupabase(
  record: UserSyncRecord,
  injectedClient?: SupabaseClient | null
): Promise<SupabaseSyncResult> {
  const client = injectedClient !== undefined ? injectedClient : getSupabaseServiceClient();
  if (!client) {
    return { synced: false, reason: 'service_role_not_configured' };
  }

  try {
    const basePayload = {
      local_user_id: record.localUserId,
      driver_name: record.driverName,
      email: record.email,
      password_hash: record.passwordHash,
      role: record.role,
      phone: record.phone,
      preferred_lang: record.preferredLang,
      last_login_at: record.lastLoginAt,
      last_logout_at: record.lastLogoutAt,
      created_at: record.createdAt,
      updated_at: new Date().toISOString(),
    };

    const fullPayload = {
      ...basePayload,
      email_verified: Boolean(record.emailVerified),
      email_verified_at: record.emailVerifiedAt ?? null,
    };

    let { error } = await client
      .from('driver_accounts')
      .upsert(fullPayload, { onConflict: 'email' });

    if (error && error.message.toLowerCase().includes('email_verified')) {
      const retry = await client
        .from('driver_accounts')
        .upsert(basePayload, { onConflict: 'email' });
      error = retry.error;
    }

    if (error) {
      console.warn(`Supabase driver_accounts sync skipped: ${error.message}`);
      return { synced: false, reason: error.message };
    }
    return { synced: true };
  } catch (err) {
    console.warn(
      `Supabase driver_accounts sync failed: ${err instanceof Error ? err.message : 'unknown'}`
    );
    return { synced: false, reason: 'network_error' };
  }
}

export async function syncSupabaseAuthRegistration(
  input: {
    name: string;
    email: string;
    password: string;
  },
  injectedClient?: SupabaseClient | null
): Promise<SupabaseSyncResult> {
  const cfg = resolveSupabaseConfig();
  if (!cfg.configured) {
    return { synced: false, reason: 'not_configured' };
  }

  try {
    if (cfg.hasServiceRole) {
      const adminClient = injectedClient !== undefined ? injectedClient : getSupabaseServiceClient();
      if (adminClient) {
        const { error } = await adminClient.auth.admin.createUser({
          email: input.email,
          password: input.password,
          email_confirm: true,
          user_metadata: { driver_name: input.name },
        });
        if (!error || error.message.toLowerCase().includes('already')) {
          return { synced: true };
        }
      }
    }

    const publicClient = injectedClient !== undefined ? injectedClient : getSupabasePublicClient();
    if (!publicClient) return { synced: false, reason: 'public_key_not_configured' };

    const { error } = await publicClient.auth.signUp({
      email: input.email,
      password: input.password,
      options: {
        data: { driver_name: input.name },
      },
    });
    if (error) {
      return { synced: false, reason: error.message };
    }
    return { synced: true };
  } catch (err) {
    return {
      synced: false,
      reason: err instanceof Error ? err.message : 'auth_sync_error',
    };
  }
}

export async function syncAuthEventToSupabase(
  event: SupabaseAuthEventPayload,
  injectedClient?: SupabaseClient | null
): Promise<SupabaseSyncResult> {
  const client = injectedClient !== undefined ? injectedClient : getSupabaseServiceClient();
  if (!client) {
    return { synced: false, reason: 'service_role_not_configured' };
  }

  try {
    const { error } = await client.from('driver_auth_logs').insert({
      local_user_id: event.localUserId,
      driver_name: event.driverName,
      email: event.email,
      role: event.role,
      event_type: event.eventType,
      portal: event.portal,
      event_at: event.eventAt,
    });

    if (error) {
      console.warn(`Supabase driver_auth_logs sync skipped: ${error.message}`);
      return { synced: false, reason: error.message };
    }

    const timestampField =
      event.eventType === 'logout'
        ? { last_logout_at: event.eventAt, updated_at: event.eventAt }
        : { last_login_at: event.eventAt, updated_at: event.eventAt };

    await client
      .from('driver_accounts')
      .update(timestampField)
      .eq('email', event.email);

    return { synced: true };
  } catch (err) {
    console.warn(
      `Supabase driver_auth_logs sync failed: ${err instanceof Error ? err.message : 'unknown'}`
    );
    return { synced: false, reason: 'network_error' };
  }
}

export async function syncTripPlanToSupabase(
  trip: SupabaseTripPlanPayload,
  injectedClient?: SupabaseClient | null
): Promise<SupabaseSyncResult> {
  const client = injectedClient !== undefined ? injectedClient : getSupabaseServiceClient();
  if (!client) {
    return { synced: false, reason: 'service_role_not_configured' };
  }

  try {
    const row = {
      local_trip_id: trip.localTripId ?? null,
      local_user_id: trip.localUserId ?? null,
      driver_name: trip.driverName ?? null,
      driver_email: trip.driverEmail ?? null,
      origin_name: trip.originName,
      origin_lat: trip.originLat,
      origin_lng: trip.originLng,
      destination_name: trip.destinationName,
      destination_lat: trip.destinationLat,
      destination_lng: trip.destinationLng,
      weather_condition: trip.weatherCondition || 'Clear',
      route_label: trip.routeLabel,
      distance_km: trip.distanceKm,
      duration_min: trip.durationMin,
      risk_score: trip.riskScore,
      hazard_count: trip.hazardCount,
      status: trip.status,
      planned_at: trip.plannedAt,
      started_at: trip.startedAt ?? null,
      ended_at: trip.endedAt ?? null,
    };

    const query =
      typeof trip.localTripId === 'number'
        ? client.from('driver_trip_plans').upsert(row, { onConflict: 'local_trip_id' })
        : client.from('driver_trip_plans').insert(row);

    const { error } = await query;
    if (error) {
      console.warn(`Supabase driver_trip_plans sync skipped: ${error.message}`);
      return { synced: false, reason: error.message };
    }
    return { synced: true };
  } catch (err) {
    console.warn(
      `Supabase driver_trip_plans sync failed: ${err instanceof Error ? err.message : 'unknown'}`
    );
    return { synced: false, reason: 'network_error' };
  }
}
