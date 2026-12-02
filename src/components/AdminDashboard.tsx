import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Check, Plus, Trash2, X } from 'lucide-react';
import { apiRequest } from '../utils/api';
import { CATEGORY_LABELS } from '../i18n/translations';
import { HazardMap } from './HazardMap';
import type {
  AdminStats,
  HazardCategory,
  HazardRecord,
  HazardReportRecord,
  LanguageCode,
  NotificationLogRecord,
  RiskLevel,
  UserProfile,
} from '../types';

interface AdminDashboardProps {
  user: UserProfile | null;
  hazards: HazardRecord[];
  lang: LanguageCode;
  onRefreshHazards: () => Promise<void>;
  onOpenAdminAuth: () => void;
  onAdminResetComplete?: () => void;
}

const ALL_CATEGORIES = Object.keys(CATEGORY_LABELS) as HazardCategory[];

export function AdminDashboard({
  user,
  hazards,
  lang,
  onRefreshHazards,
  onOpenAdminAuth,
  onAdminResetComplete,
}: AdminDashboardProps) {
  const [stats, setStats] = useState<AdminStats | null>(null);
  const [reports, setReports] = useState<HazardReportRecord[]>([]);
  const [users, setUsers] = useState<UserProfile[]>([]);
  const [notifications, setNotifications] = useState<NotificationLogRecord[]>([]);
  const [tab, setTab] = useState<'overview' | 'reports' | 'hazards' | 'users'>('overview');
  const [searchQuery, setSearchQuery] = useState('');
  const [expiryInputs, setExpiryInputs] = useState<Record<number, string>>({});
  const [actionError, setActionError] = useState<string | null>(null);

  // Admin creation & fresh reset states
  const [newAdminName, setNewAdminName] = useState('');
  const [newAdminEmail, setNewAdminEmail] = useState('');
  const [newAdminPassword, setNewAdminPassword] = useState('');
  const [newAdminPin, setNewAdminPin] = useState('');
  const [confirmAdminPassForCreate, setConfirmAdminPassForCreate] = useState('');
  const [adminActionSuccess, setAdminActionSuccess] = useState<string | null>(null);
  const [resetConfirmPass, setResetConfirmPass] = useState('');
  const [resetPending, setResetPending] = useState(false);

  // Add Hazard Form
  const [showAddForm, setShowAddForm] = useState(false);
  const [newLocationName, setNewLocationName] = useState('');
  const [newState, setNewState] = useState('Karnataka');
  const [newDistrict, setNewDistrict] = useState('Bengaluru');
  const [newLat, setNewLat] = useState(12.9716);
  const [newLng, setNewLng] = useState(77.5946);
  const [newCategory, setNewCategory] = useState<HazardCategory>('accident_blackspot');
  const [newRiskLevel, setNewRiskLevel] = useState<RiskLevel>('HIGH');
  const [newWarningDist, setNewWarningDist] = useState(300);
  const [newDescription, setNewDescription] = useState('');

  const loadAdminData = useCallback(async () => {
    if (!user || user.role !== 'admin') return;
    try {
      const [sRes, rRes, uRes, nRes] = await Promise.all([
        apiRequest<{ stats: AdminStats }>('/api/admin/stats'),
        apiRequest<{ reports: HazardReportRecord[] }>('/api/admin/reports'),
        apiRequest<{ users: UserProfile[] }>('/api/admin/users'),
        apiRequest<{ notifications: NotificationLogRecord[] }>('/api/admin/notifications'),
      ]);
      setStats(sRes.stats);
      setReports(rRes.reports);
      setUsers(uRes.users);
      setNotifications(nRes.notifications);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Unable to load admin data.');
    }
  }, [user]);

  useEffect(() => {
    void loadAdminData();
  }, [loadAdminData]);

  if (!user || user.role !== 'admin') {
    return (
      <div className="flex-1 bg-slate-50 flex items-center justify-center p-6">
        <div className="bg-white border border-slate-200 rounded-xl p-8 max-w-md w-full text-center space-y-4">
          <h1 className="text-lg font-bold text-slate-900">Provider & Admin Portal</h1>
          {user ? (
            <p className="text-sm text-slate-600">
              You are currently signed in as a Driver (<span className="font-medium text-slate-800">{user.email}</span>).
              Sign in with an Admin account (or create a fresh Admin account if not claimed yet) to
              verify hazard reports, manage blackspots, and review safety analytics.
            </p>
          ) : (
            <p className="text-sm text-slate-600">
              Sign in with your Admin Email &amp; Password (or create a fresh Admin account if none
              exists yet) to verify user hazard reports, manage blackspots, and review safety
              analytics.
            </p>
          )}
          <button
            type="button"
            onClick={onOpenAdminAuth}
            className="px-5 py-2.5 text-sm font-semibold text-white bg-slate-900 hover:bg-slate-800 rounded-lg cursor-pointer"
          >
            Open Admin Sign In
          </button>
        </div>
      </div>
    );
  }

  async function handleReviewReport(reportId: number, decision: 'verified' | 'rejected') {
    setActionError(null);
    try {
      await apiRequest(`/api/admin/reports/${reportId}/review`, {
        method: 'POST',
        body: JSON.stringify({
          decision,
          expiryDate: expiryInputs[reportId] || null,
          riskLevel: 'MEDIUM',
          warningDistanceM: 300,
        }),
      });
      await Promise.all([loadAdminData(), onRefreshHazards()]);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Failed to review report.');
    }
  }

  async function handleAddHazard(e: FormEvent) {
    e.preventDefault();
    setActionError(null);
    try {
      await apiRequest('/api/admin/hazards', {
        method: 'POST',
        body: JSON.stringify({
          state: newState,
          district: newDistrict,
          locationName: newLocationName,
          latitude: Number(newLat),
          longitude: Number(newLng),
          category: newCategory,
          riskLevel: newRiskLevel,
          warningDistanceM: Number(newWarningDist),
          verificationStatus: 'verified',
          description: newDescription || 'Admin verified road hazard.',
        }),
      });
      setNewLocationName('');
      setNewDescription('');
      setShowAddForm(false);
      await Promise.all([loadAdminData(), onRefreshHazards()]);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Unable to add hazard.');
    }
  }

  async function handleVerifyCandidate(h: HazardRecord) {
    try {
      await apiRequest(`/api/admin/hazards/${h.id}`, {
        method: 'PUT',
        body: JSON.stringify({ verificationStatus: 'verified' }),
      });
      await Promise.all([loadAdminData(), onRefreshHazards()]);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Update failed.');
    }
  }

  async function handleDeleteHazard(id: number) {
    try {
      await apiRequest(`/api/admin/hazards/${id}`, { method: 'DELETE' });
      await Promise.all([loadAdminData(), onRefreshHazards()]);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Delete failed.');
    }
  }

  async function handleCreateAdmin(e: FormEvent) {
    e.preventDefault();
    setActionError(null);
    setAdminActionSuccess(null);
    try {
      const res = await apiRequest<{ user: UserProfile }>('/api/admin/create-admin', {
        method: 'POST',
        body: JSON.stringify({
          currentAdminPassword: confirmAdminPassForCreate,
          name: newAdminName.trim(),
          email: newAdminEmail.trim().toLowerCase(),
          password: newAdminPassword,
          recoveryPin: newAdminPin.trim(),
        }),
      });
      setNewAdminName('');
      setNewAdminEmail('');
      setNewAdminPassword('');
      setNewAdminPin('');
      setConfirmAdminPassForCreate('');
      setAdminActionSuccess(`Created new admin account: ${res.user.email}`);
      await loadAdminData();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Unable to create admin.');
    }
  }

  async function handleResetAdminAuth(e: FormEvent) {
    e.preventDefault();
    setActionError(null);
    setResetPending(true);
    try {
      await apiRequest('/api/admin/reset-admin-auth', {
        method: 'POST',
        body: JSON.stringify({ currentAdminPassword: resetConfirmPass }),
      });
      setResetConfirmPass('');
      onAdminResetComplete?.();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Unable to reset admin auth.');
    } finally {
      setResetPending(false);
    }
  }

  const filteredHazards = hazards.filter(
    (h) =>
      h.locationName.toLowerCase().includes(searchQuery.toLowerCase()) ||
      h.district.toLowerCase().includes(searchQuery.toLowerCase()) ||
      h.category.toLowerCase().includes(searchQuery.toLowerCase())
  );

  const pendingReportsList = reports.filter((r) => r.status === 'pending');
  const maxCategoryCount = Math.max(
    1,
    ...(stats?.categoryCounts.map((c) => c.count) ?? [1])
  );

  return (
    <div className="flex-1 overflow-y-auto bg-slate-50 p-4 lg:p-6">
      <div className="max-w-7xl mx-auto space-y-6">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h1 className="text-xl font-bold text-slate-900">
              Provider & Road Safety Admin Dashboard
            </h1>
            <p className="text-sm text-slate-600 mt-0.5">
              Manage accident blackspots, verify driver reports, and audit data quality.
            </p>
          </div>
          <div className="flex items-center gap-1 p-1 bg-white border border-slate-200 rounded-lg self-start">
            {(
              [
                ['overview', 'Overview'],
                ['reports', `Reports (${pendingReportsList.length})`],
                ['hazards', `Hazards (${hazards.length})`],
                ['users', 'Users & Logs'],
              ] as const
            ).map(([id, label]) => (
              <button
                key={id}
                type="button"
                onClick={() => setTab(id)}
                className={`px-3 py-1.5 text-xs font-medium rounded-md cursor-pointer whitespace-nowrap ${
                  tab === id
                    ? 'bg-slate-900 text-white'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        {actionError && (
          <div role="alert" className="p-3 bg-red-50 border border-red-200 rounded-lg text-xs text-red-800">
            {actionError}
          </div>
        )}

        {/* KPI Strip */}
        {stats && (
          <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-3">
            {[
              ['Registered Users', stats.totalUsers],
              ['Accident Records', stats.totalAccidents],
              ['Verified Blackspots', stats.totalVerifiedBlackspots],
              ['Active Hazards', stats.totalActiveHazards],
              ['Pending Reports', stats.pendingReports],
              ['Notifications', stats.totalNotifications],
            ].map(([label, val]) => (
              <div key={String(label)} className="bg-white border border-slate-200 rounded-xl p-4">
                <div className="text-xs text-slate-500">{label}</div>
                <div className="text-2xl font-bold text-slate-900 font-mono tabular-nums mt-1">
                  {val}
                </div>
              </div>
            ))}
          </div>
        )}

        {tab === 'overview' && stats && (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-stretch">
            {/* Category Distribution */}
            <div className="lg:col-span-5 bg-white border border-slate-200 rounded-xl p-5 space-y-4">
              <h2 className="text-sm font-bold text-slate-900">Hazard Distribution by Category</h2>
              <div className="space-y-2.5">
                {stats.categoryCounts.map((item) => {
                  const pct = Math.round((item.count / maxCategoryCount) * 100);
                  const catLabel =
                    CATEGORY_LABELS[item.category as HazardCategory]?.[lang] ?? item.category;
                  return (
                    <div key={item.category} className="space-y-1">
                      <div className="flex justify-between text-xs">
                        <span className="text-slate-700">{catLabel}</span>
                        <span className="font-mono font-semibold text-slate-900 tabular-nums">
                          {item.count}
                        </span>
                      </div>
                      <div className="h-2 bg-slate-100 rounded-full overflow-hidden">
                        <div className="h-full bg-blue-700" style={{ width: `${pct}%` }} />
                      </div>
                    </div>
                  );
                })}
              </div>

              <div className="pt-3 border-t border-slate-100 text-xs text-slate-600 space-y-1">
                <div className="font-semibold text-slate-900">Data Quality Summary</div>
                <div>
                  Verified Records: <strong className="font-mono">{stats.dataQuality.verifiedCount}</strong> ·
                  Candidate Unverified:{' '}
                  <strong className="font-mono">{stats.dataQuality.candidateCount}</strong>
                </div>
                <div>
                  Last Database Update:{' '}
                  <span className="font-mono">
                    {stats.dataQuality.lastUpdatedAt
                      ? stats.dataQuality.lastUpdatedAt.slice(0, 16).replace('T', ' ')
                      : 'N/A'}
                  </span>
                </div>
              </div>
            </div>

            {/* Admin Hazard Map */}
            <div className="lg:col-span-7 bg-white border border-slate-200 rounded-xl overflow-hidden flex flex-col min-h-[460px]">
              <div className="px-4 py-3 border-b border-slate-200 text-xs font-bold text-slate-900">
                National & Karnataka Hazard Registry Map
              </div>
              <div className="flex-1 min-h-[420px]">
                <HazardMap
                  hazards={hazards}
                  routes={[]}
                  selectedRouteId={null}
                  vehiclePos={null}
                  originPos={null}
                  destinationPos={null}
                  layers={{
                    blackspots: true,
                    roadHazards: true,
                    construction: true,
                    hillGhat: true,
                    candidateReports: true,
                    routeInfo: false,
                  }}
                  lang={lang}
                />
              </div>
            </div>
          </div>
        )}

        {tab === 'reports' && (
          <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
            <h2 className="text-sm font-bold text-slate-900">User-Submitted Hazard Reports</h2>
            {reports.length === 0 ? (
              <p className="text-xs text-slate-500">No user hazard reports submitted yet.</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="border-b border-slate-200 text-slate-500">
                      <th className="py-2 pr-3 font-medium">Location</th>
                      <th className="py-2 px-3 font-medium">Reporter</th>
                      <th className="py-2 px-3 font-medium">Category</th>
                      <th className="py-2 px-3 font-medium">Description</th>
                      <th className="py-2 px-3 font-medium">Status</th>
                      <th className="py-2 px-3 font-medium">Expiry Date (Optional)</th>
                      <th className="py-2 pl-3 font-medium text-right">Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {reports.map((r) => (
                      <tr key={r.id}>
                        <td className="py-2.5 pr-3 font-medium text-slate-900">
                          <div>{r.locationName}</div>
                          <div className="font-mono text-[11px] text-slate-500">
                            {r.latitude.toFixed(4)}, {r.longitude.toFixed(4)}
                          </div>
                        </td>
                        <td className="py-2.5 px-3 text-slate-700">{r.reporterName}</td>
                        <td className="py-2.5 px-3 text-slate-700">
                          {CATEGORY_LABELS[r.category]?.[lang] ?? r.category}
                        </td>
                        <td className="py-2.5 px-3 text-slate-600 max-w-xs">{r.description}</td>
                        <td className="py-2.5 px-3 font-semibold">
                          <span
                            className={
                              r.status === 'verified'
                                ? 'text-emerald-700'
                                : r.status === 'rejected'
                                ? 'text-red-700'
                                : 'text-amber-700'
                            }
                          >
                            {r.status}
                          </span>
                        </td>
                        <td className="py-2.5 px-3">
                          {r.status === 'pending' ? (
                            <input
                              type="date"
                              aria-label={`Expiry date for report ${r.id}`}
                              value={expiryInputs[r.id] || ''}
                              onChange={(e) =>
                                setExpiryInputs((prev) => ({ ...prev, [r.id]: e.target.value }))
                              }
                              className="px-2 py-1 border border-slate-300 rounded text-xs"
                            />
                          ) : (
                            <span className="font-mono text-slate-500">{r.expiryDate || 'None'}</span>
                          )}
                        </td>
                        <td className="py-2.5 pl-3 text-right whitespace-nowrap">
                          {r.status === 'pending' ? (
                            <div className="inline-flex items-center gap-1.5">
                              <button
                                type="button"
                                onClick={() => void handleReviewReport(r.id, 'verified')}
                                className="inline-flex items-center gap-1 px-2.5 py-1 bg-emerald-700 hover:bg-emerald-800 text-white rounded cursor-pointer"
                              >
                                <Check className="w-3 h-3" />
                                Verify
                              </button>
                              <button
                                type="button"
                                onClick={() => void handleReviewReport(r.id, 'rejected')}
                                className="inline-flex items-center gap-1 px-2.5 py-1 bg-red-700 hover:bg-red-800 text-white rounded cursor-pointer"
                              >
                                <X className="w-3 h-3" />
                                Reject
                              </button>
                            </div>
                          ) : (
                            <span className="text-slate-400">Reviewed</span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}

        {tab === 'hazards' && (
          <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <input
                type="search"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search hazard location, district, or category..."
                className="px-3 py-1.5 text-sm border border-slate-300 rounded-lg w-full sm:w-80"
              />
              <button
                type="button"
                onClick={() => setShowAddForm((v) => !v)}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-white bg-blue-700 hover:bg-blue-800 rounded-lg cursor-pointer self-start"
              >
                <Plus className="w-3.5 h-3.5" />
                Add Hazard / Blackspot
              </button>
            </div>

            {showAddForm && (
              <form
                onSubmit={handleAddHazard}
                className="p-4 bg-slate-50 border border-slate-200 rounded-lg grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs"
              >
                <input
                  type="text"
                  required
                  placeholder="Location Name"
                  value={newLocationName}
                  onChange={(e) => setNewLocationName(e.target.value)}
                  className="px-3 py-2 border border-slate-300 rounded-md bg-white"
                />
                <input
                  type="text"
                  required
                  placeholder="State"
                  value={newState}
                  onChange={(e) => setNewState(e.target.value)}
                  className="px-3 py-2 border border-slate-300 rounded-md bg-white"
                />
                <input
                  type="text"
                  required
                  placeholder="District"
                  value={newDistrict}
                  onChange={(e) => setNewDistrict(e.target.value)}
                  className="px-3 py-2 border border-slate-300 rounded-md bg-white"
                />
                <input
                  type="number"
                  step="0.0001"
                  required
                  placeholder="Latitude"
                  value={newLat}
                  onChange={(e) => setNewLat(Number(e.target.value))}
                  className="px-3 py-2 font-mono border border-slate-300 rounded-md bg-white"
                />
                <input
                  type="number"
                  step="0.0001"
                  required
                  placeholder="Longitude"
                  value={newLng}
                  onChange={(e) => setNewLng(Number(e.target.value))}
                  className="px-3 py-2 font-mono border border-slate-300 rounded-md bg-white"
                />
                <select
                  value={newCategory}
                  onChange={(e) => setNewCategory(e.target.value as HazardCategory)}
                  className="px-3 py-2 border border-slate-300 rounded-md bg-white"
                >
                  {ALL_CATEGORIES.map((c) => (
                    <option key={c} value={c}>
                      {CATEGORY_LABELS[c].en}
                    </option>
                  ))}
                </select>
                <select
                  value={newRiskLevel}
                  onChange={(e) => setNewRiskLevel(e.target.value as RiskLevel)}
                  className="px-3 py-2 border border-slate-300 rounded-md bg-white"
                >
                  <option value="LOW">LOW</option>
                  <option value="MEDIUM">MEDIUM</option>
                  <option value="HIGH">HIGH</option>
                  <option value="CRITICAL">CRITICAL</option>
                </select>
                <input
                  type="number"
                  min={100}
                  max={1000}
                  value={newWarningDist}
                  onChange={(e) => setNewWarningDist(Number(e.target.value))}
                  placeholder="Warning Distance (m)"
                  className="px-3 py-2 font-mono border border-slate-300 rounded-md bg-white"
                />
                <input
                  type="text"
                  placeholder="Short description"
                  value={newDescription}
                  onChange={(e) => setNewDescription(e.target.value)}
                  className="px-3 py-2 border border-slate-300 rounded-md bg-white"
                />
                <div className="sm:col-span-3 flex justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => setShowAddForm(false)}
                    className="px-3 py-1.5 border border-slate-300 rounded-md bg-white cursor-pointer"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    className="px-4 py-1.5 bg-blue-700 text-white font-semibold rounded-md cursor-pointer"
                  >
                    Save Hazard Record
                  </button>
                </div>
              </form>
            )}

            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-slate-200 text-slate-500">
                    <th className="py-2 pr-3 font-medium">Location</th>
                    <th className="py-2 px-3 font-medium">Category</th>
                    <th className="py-2 px-3 font-medium">Risk</th>
                    <th className="py-2 px-3 font-medium">Verification</th>
                    <th className="py-2 px-3 font-medium text-right">Threshold</th>
                    <th className="py-2 pl-3 font-medium text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {filteredHazards.map((h) => (
                    <tr key={h.id}>
                      <td className="py-2.5 pr-3">
                        <div className="font-medium text-slate-900">{h.locationName}</div>
                        <div className="text-[11px] text-slate-500">
                          {h.district}, {h.state} ·{' '}
                          <span className="font-mono">
                            {h.latitude.toFixed(4)}, {h.longitude.toFixed(4)}
                          </span>
                        </div>
                      </td>
                      <td className="py-2.5 px-3 text-slate-700">
                        {CATEGORY_LABELS[h.category]?.[lang] ?? h.category}
                      </td>
                      <td className="py-2.5 px-3 font-semibold">{h.riskLevel}</td>
                      <td className="py-2.5 px-3">
                        <span
                          className={
                            h.verificationStatus === 'verified'
                              ? 'text-emerald-700 font-medium'
                              : 'text-amber-700 font-medium'
                          }
                        >
                          {h.verificationStatus}
                        </span>
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono tabular-nums">
                        {h.warningDistanceM} m
                      </td>
                      <td className="py-2.5 pl-3 text-right whitespace-nowrap space-x-2">
                        {h.verificationStatus !== 'verified' && (
                          <button
                            type="button"
                            onClick={() => void handleVerifyCandidate(h)}
                            className="text-emerald-700 hover:underline font-medium cursor-pointer"
                          >
                            Verify
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => void handleDeleteHazard(h.id)}
                          aria-label={`Delete ${h.locationName}`}
                          className="inline-flex items-center text-red-700 hover:text-red-900 cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {tab === 'users' && (
          <div className="space-y-6">
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
              <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
                <h2 className="text-sm font-bold text-slate-900">Registered Users</h2>
                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse text-xs">
                    <thead>
                      <tr className="border-b border-slate-200 text-slate-500">
                        <th className="py-2 pr-3 font-medium">Name</th>
                        <th className="py-2 px-3 font-medium">Email</th>
                        <th className="py-2 px-3 font-medium">Role</th>
                        <th className="py-2 pl-3 font-medium">Language</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {users.map((u) => (
                        <tr key={u.id}>
                          <td className="py-2 pr-3 font-medium text-slate-900">{u.name}</td>
                          <td className="py-2 px-3 text-slate-600">{u.email}</td>
                          <td className="py-2 px-3 font-mono">{u.role}</td>
                          <td className="py-2 pl-3 font-mono">{u.preferredLang}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>

              <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
                <h2 className="text-sm font-bold text-slate-900">System Notifications</h2>
                {notifications.length === 0 ? (
                  <p className="text-xs text-slate-500">No notification events logged yet.</p>
                ) : (
                  <ul className="divide-y divide-slate-100 text-xs">
                    {notifications.slice(0, 12).map((n) => (
                      <li key={n.id} className="py-2">
                        <div className="flex justify-between font-semibold text-slate-900">
                          <span>{n.title}</span>
                          <span className="font-mono text-slate-500">
                            {n.channel} · {n.status}
                          </span>
                        </div>
                        <p className="text-slate-600 mt-0.5">{n.body}</p>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
              <form
                onSubmit={handleCreateAdmin}
                className="bg-white border border-slate-200 rounded-xl p-5 space-y-3"
              >
                <h2 className="text-sm font-bold text-slate-900">Add Another Admin Account</h2>
                <p className="text-xs text-slate-600">
                  Authorize a new administrator account with its own email, password, and recovery
                  PIN.
                </p>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-xs">
                  <input
                    type="text"
                    required
                    placeholder="Admin Full Name"
                    value={newAdminName}
                    onChange={(e) => setNewAdminName(e.target.value)}
                    className="h-9 px-3 border border-slate-300 rounded-md"
                  />
                  <input
                    type="email"
                    required
                    placeholder="Admin Email"
                    value={newAdminEmail}
                    onChange={(e) => setNewAdminEmail(e.target.value)}
                    className="h-9 px-3 border border-slate-300 rounded-md"
                  />
                  <input
                    type="password"
                    required
                    placeholder="New Admin Password (8+ chars)"
                    value={newAdminPassword}
                    onChange={(e) => setNewAdminPassword(e.target.value)}
                    className="h-9 px-3 border border-slate-300 rounded-md"
                  />
                  <input
                    type="password"
                    required
                    placeholder="Recovery PIN (6+ chars)"
                    value={newAdminPin}
                    onChange={(e) => setNewAdminPin(e.target.value)}
                    className="h-9 px-3 border border-slate-300 rounded-md"
                  />
                  <input
                    type="password"
                    required
                    placeholder="Confirm Your Current Admin Password"
                    value={confirmAdminPassForCreate}
                    onChange={(e) => setConfirmAdminPassForCreate(e.target.value)}
                    className="sm:col-span-2 h-9 px-3 border border-slate-300 rounded-md"
                  />
                </div>
                {adminActionSuccess && (
                  <p className="text-xs text-emerald-700 font-medium">{adminActionSuccess}</p>
                )}
                <button
                  type="submit"
                  className="px-4 py-2 text-xs font-semibold text-white bg-blue-700 hover:bg-blue-800 rounded-md cursor-pointer"
                >
                  Create Admin Account
                </button>
              </form>

              <form
                onSubmit={handleResetAdminAuth}
                className="bg-white border border-red-200 rounded-xl p-5 space-y-3"
              >
                <h2 className="text-sm font-bold text-red-900">
                  Reset Admin Authentication (Start Fresh)
                </h2>
                <p className="text-xs text-slate-600">
                  Clears all existing Admin accounts and Admin sessions so you can set up fresh Admin
                  credentials from the beginning. Driver accounts remain untouched.
                </p>
                <input
                  type="password"
                  required
                  placeholder="Enter your current Admin password to confirm"
                  value={resetConfirmPass}
                  onChange={(e) => setResetConfirmPass(e.target.value)}
                  className="w-full h-9 px-3 text-xs border border-slate-300 rounded-md"
                />
                <button
                  type="submit"
                  disabled={resetPending}
                  className="px-4 py-2 text-xs font-semibold text-white bg-red-700 hover:bg-red-800 disabled:opacity-60 rounded-md cursor-pointer"
                >
                  {resetPending ? 'Resetting...' : 'Reset Admin Auth & Start New'}
                </button>
              </form>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
