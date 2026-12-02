import { useEffect, useState } from 'react';
import { Trash2 } from 'lucide-react';
import { apiRequest } from '../utils/api';
import type {
  AlertRecord,
  NotificationLogRecord,
  TripRecord,
  UserProfile,
} from '../types';

interface TripHistoryViewProps {
  user: UserProfile | null;
  onUserUpdated: (user: UserProfile) => void;
  onOpenAuth: () => void;
}

export function TripHistoryView({ user, onUserUpdated, onOpenAuth }: TripHistoryViewProps) {
  const [trips, setTrips] = useState<TripRecord[]>([]);
  const [alerts, setAlerts] = useState<AlertRecord[]>([]);
  const [notifications, setNotifications] = useState<NotificationLogRecord[]>([]);
  const [loading, setLoading] = useState(false);
  const [privacyStatus, setPrivacyStatus] = useState<string | null>(null);

  useEffect(() => {
    if (!user) return;
    setLoading(true);
    Promise.all([
      apiRequest<{ trips: TripRecord[] }>('/api/trips'),
      apiRequest<{ alerts: AlertRecord[]; notifications: NotificationLogRecord[] }>('/api/alerts'),
    ])
      .then(([tRes, aRes]) => {
        setTrips(tRes.trips);
        setAlerts(aRes.alerts);
        setNotifications(aRes.notifications);
      })
      .catch(() => {})
      .finally(() => setLoading(false));
  }, [user]);

  async function togglePreference(
    field: 'notifyBrowser' | 'notifySms' | 'notifyEmail' | 'saveGpsHistory',
    value: boolean
  ) {
    try {
      const res = await apiRequest<{ user: UserProfile }>('/api/auth/preferences', {
        method: 'PATCH',
        body: JSON.stringify({ [field]: value }),
      });
      onUserUpdated(res.user);
    } catch {
      // Ignore
    }
  }

  async function clearGpsHistory() {
    try {
      const res = await apiRequest<{ deletedPings: number }>('/api/gps/history', {
        method: 'DELETE',
      });
      setPrivacyStatus(`Deleted ${res.deletedPings} stored GPS ping records.`);
    } catch {
      setPrivacyStatus('Unable to clear GPS history.');
    }
  }

  if (!user) {
    return (
      <div className="flex-1 bg-slate-50 flex items-center justify-center p-6">
        <div className="bg-white border border-slate-200 rounded-xl p-8 max-w-md w-full text-center space-y-4">
          <h1 className="text-lg font-bold text-slate-900">Driver Trip & Alert History</h1>
          <p className="text-sm text-slate-600">
            Sign in with your driver account to view saved trips, road hazard alerts, notification
            preferences, and GPS privacy controls.
          </p>
          <button
            type="button"
            onClick={onOpenAuth}
            className="px-5 py-2.5 text-sm font-semibold text-white bg-blue-700 hover:bg-blue-800 rounded-lg cursor-pointer"
          >
            Sign In / Register
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="flex-1 overflow-y-auto bg-slate-50 p-4 lg:p-6">
      <div className="max-w-6xl mx-auto space-y-6">
        <div>
          <h1 className="text-xl font-bold text-slate-900">
            Trip History, Notifications & Location Privacy
          </h1>
          <p className="text-sm text-slate-600 mt-1">
            Signed in as {user.name} ({user.email}) · Preferred voice language:{' '}
            {user.preferredLang === 'kn' ? 'Kannada (kn-IN)' : 'English (en-IN)'}
          </p>
        </div>

        {/* Privacy & Notification Preferences */}
        <div className="bg-white border border-slate-200 rounded-xl p-5 grid grid-cols-1 md:grid-cols-2 gap-6">
          <div className="space-y-3">
            <h2 className="text-sm font-bold text-slate-900">Notification Channels</h2>
            <label className="flex items-center justify-between text-xs text-slate-700 cursor-pointer">
              <span>Browser safety notifications (when permitted)</span>
              <input
                type="checkbox"
                checked={user.notifyBrowser}
                onChange={(e) => void togglePreference('notifyBrowser', e.target.checked)}
              />
            </label>
            <label className="flex items-center justify-between text-xs text-slate-700 cursor-pointer">
              <span>SMS critical alerts (requires Twilio server config)</span>
              <input
                type="checkbox"
                checked={user.notifySms}
                onChange={(e) => void togglePreference('notifySms', e.target.checked)}
              />
            </label>
            <label className="flex items-center justify-between text-xs text-slate-700 cursor-pointer">
              <span>Email safety & report updates (requires SMTP/webhook config)</span>
              <input
                type="checkbox"
                checked={user.notifyEmail}
                onChange={(e) => void togglePreference('notifyEmail', e.target.checked)}
              />
            </label>
          </div>

          <div className="space-y-3 md:border-l md:border-slate-100 md:pl-6">
            <h2 className="text-sm font-bold text-slate-900">GPS Location Privacy</h2>
            <label className="flex items-center justify-between text-xs text-slate-700 cursor-pointer">
              <span>Store route GPS pings in database during navigation</span>
              <input
                type="checkbox"
                checked={user.saveGpsHistory}
                onChange={(e) => void togglePreference('saveGpsHistory', e.target.checked)}
              />
            </label>
            <div className="flex items-center gap-3 pt-1">
              <button
                type="button"
                onClick={clearGpsHistory}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-red-700 bg-red-50 hover:bg-red-100 border border-red-200 rounded-md cursor-pointer"
              >
                <Trash2 className="w-3.5 h-3.5" />
                Delete Stored GPS History
              </button>
              {privacyStatus && <span className="text-xs text-slate-600">{privacyStatus}</span>}
            </div>
          </div>
        </div>

        {/* Trips Table */}
        <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
          <h2 className="text-sm font-bold text-slate-900">Previous & Active Trips</h2>
          {loading ? (
            <p className="text-xs text-slate-500">Loading trips...</p>
          ) : trips.length === 0 ? (
            <p className="text-xs text-slate-500">
              No trips logged yet. Plan a route in Navigation and click Start Navigation.
            </p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-slate-200 text-slate-500">
                    <th className="py-2 pr-3 font-medium">Route</th>
                    <th className="py-2 px-3 font-medium">Selected Option</th>
                    <th className="py-2 px-3 font-medium text-right">Distance</th>
                    <th className="py-2 px-3 font-medium text-right">Est. Risk</th>
                    <th className="py-2 px-3 font-medium text-right">Hazards</th>
                    <th className="py-2 px-3 font-medium">Status</th>
                    <th className="py-2 pl-3 font-medium">Started</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {trips.map((tr) => (
                    <tr key={tr.id}>
                      <td className="py-2.5 pr-3 font-medium text-slate-900">
                        {tr.originName} → {tr.destinationName}
                      </td>
                      <td className="py-2.5 px-3 text-slate-700">{tr.routeLabel}</td>
                      <td className="py-2.5 px-3 text-right font-mono tabular-nums">
                        {tr.distanceKm} km
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono tabular-nums">
                        {tr.riskScore}/100
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono tabular-nums">
                        {tr.hazardCount}
                      </td>
                      <td className="py-2.5 px-3 font-medium text-slate-700">{tr.status}</td>
                      <td className="py-2.5 pl-3 font-mono tabular-nums text-slate-500">
                        {tr.startedAt.slice(0, 16).replace('T', ' ')}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>

        {/* Alerts & Notification History */}
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
            <h2 className="text-sm font-bold text-slate-900">Triggered Road Alerts</h2>
            {alerts.length === 0 ? (
              <p className="text-xs text-slate-500">No route alerts recorded yet.</p>
            ) : (
              <ul className="divide-y divide-slate-100 text-xs">
                {alerts.slice(0, 10).map((a, idx) => (
                  <li key={a.id ?? idx} className="py-2.5">
                    <div className="flex justify-between font-semibold text-slate-900">
                      <span>{a.title}</span>
                      <span className="font-mono text-slate-500">{a.priority}</span>
                    </div>
                    <p className="text-slate-600 mt-0.5">{a.messageEn}</p>
                  </li>
                ))}
              </ul>
            )}
          </div>

          <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
            <h2 className="text-sm font-bold text-slate-900">Notification Delivery Log</h2>
            {notifications.length === 0 ? (
              <p className="text-xs text-slate-500">No notifications dispatched yet.</p>
            ) : (
              <ul className="divide-y divide-slate-100 text-xs">
                {notifications.slice(0, 10).map((n) => (
                  <li key={n.id} className="py-2.5">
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
      </div>
    </div>
  );
}
