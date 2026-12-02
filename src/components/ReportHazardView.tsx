import { useEffect, useState, type ChangeEvent, type FormEvent } from 'react';
import { MapPin, Upload } from 'lucide-react';
import { apiRequest } from '../utils/api';
import { CATEGORY_LABELS } from '../i18n/translations';
import { HazardMap } from './HazardMap';
import type {
  HazardCategory,
  HazardRecord,
  HazardReportRecord,
  LanguageCode,
  UserProfile,
} from '../types';

interface ReportHazardViewProps {
  user: UserProfile | null;
  hazards: HazardRecord[];
  lang: LanguageCode;
  onOpenAuth: () => void;
}

const REPORTABLE_CATEGORIES: HazardCategory[] = [
  'pothole',
  'road_construction',
  'waterlogging',
  'landslide_prone',
  'sharp_curve',
  'accident_blackspot',
  'blind_crossing',
  'narrow_bridge',
  'fog_prone',
  'animal_crossing',
  'school_zone',
];

export function ReportHazardView({ user, hazards, lang, onOpenAuth }: ReportHazardViewProps) {
  const [category, setCategory] = useState<HazardCategory>('pothole');
  const [latitude, setLatitude] = useState(12.9716);
  const [longitude, setLongitude] = useState(77.5946);
  const [locationName, setLocationName] = useState('');
  const [description, setDescription] = useState('');
  const [photoDataUrl, setPhotoDataUrl] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);
  const [myReports, setMyReports] = useState<HazardReportRecord[]>([]);

  useEffect(() => {
    if (!user) {
      setMyReports([]);
      return;
    }
    apiRequest<{ reports: HazardReportRecord[] }>('/api/reports/mine')
      .then((res) => setMyReports(res.reports))
      .catch(() => {});
  }, [user]);

  function handleUseGps() {
    if (!navigator.geolocation) {
      setError('Geolocation is not supported in this browser.');
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setLatitude(Number(pos.coords.latitude.toFixed(5)));
        setLongitude(Number(pos.coords.longitude.toFixed(5)));
        setError(null);
      },
      () => {
        setError('Unable to read GPS coordinates. Click directly on the map to pick a pin.');
      }
    );
  }

  function handleFileChange(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) {
      setPhotoDataUrl(null);
      return;
    }
    if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type)) {
      setError('Only PNG, JPEG, or WEBP photos are supported.');
      return;
    }
    if (file.size > 2 * 1024 * 1024) {
      setError('Photo size must be under 2 MB.');
      return;
    }

    const reader = new FileReader();
    reader.onload = () => {
      setPhotoDataUrl(typeof reader.result === 'string' ? reader.result : null);
      setError(null);
    };
    reader.readAsDataURL(file);
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (!user) {
      onOpenAuth();
      return;
    }
    setSubmitting(true);
    setError(null);
    setSuccessMsg(null);

    try {
      const res = await apiRequest<{ report: HazardReportRecord }>('/api/reports', {
        method: 'POST',
        body: JSON.stringify({
          category,
          latitude: Number(latitude),
          longitude: Number(longitude),
          locationName,
          description,
          photoDataUrl,
        }),
      });
      setMyReports((prev) => [res.report, ...prev]);
      setLocationName('');
      setDescription('');
      setPhotoDataUrl(null);
      setSuccessMsg(
        'Report submitted with pending verification status. An administrator will review it before automatic alerts trigger.'
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to submit hazard report.');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="flex-1 overflow-y-auto bg-slate-50 p-4 lg:p-6">
      <div className="max-w-6xl mx-auto space-y-6">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <div>
            <h1 className="text-xl font-bold text-slate-900">Report Road Hazard</h1>
            <p className="text-sm text-slate-600 mt-1">
              Submitted reports enter a pending verification queue. Only admin-verified records trigger critical warnings.
            </p>
          </div>
          {!user && (
            <button
              type="button"
              onClick={onOpenAuth}
              className="px-4 py-2 text-xs font-semibold text-white bg-blue-700 hover:bg-blue-800 rounded-lg cursor-pointer self-start"
            >
              Sign In to Submit Report
            </button>
          )}
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          {/* Submission Form */}
          <form
            onSubmit={handleSubmit}
            className="lg:col-span-5 bg-white border border-slate-200 rounded-xl p-5 space-y-4"
          >
            <div>
              <label htmlFor="rep-category" className="block text-xs font-medium text-slate-700 mb-1">
                Hazard Category
              </label>
              <select
                id="rep-category"
                value={category}
                onChange={(e) => setCategory(e.target.value as HazardCategory)}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
              >
                {REPORTABLE_CATEGORIES.map((c) => (
                  <option key={c} value={c}>
                    {CATEGORY_LABELS[c][lang]}
                  </option>
                ))}
              </select>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label htmlFor="rep-lat" className="block text-xs font-medium text-slate-700 mb-1">
                  Latitude
                </label>
                <input
                  id="rep-lat"
                  type="number"
                  step="0.00001"
                  required
                  value={latitude}
                  onChange={(e) => setLatitude(Number(e.target.value))}
                  className="w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-lg"
                />
              </div>
              <div>
                <label htmlFor="rep-lng" className="block text-xs font-medium text-slate-700 mb-1">
                  Longitude
                </label>
                <input
                  id="rep-lng"
                  type="number"
                  step="0.00001"
                  required
                  value={longitude}
                  onChange={(e) => setLongitude(Number(e.target.value))}
                  className="w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-lg"
                />
              </div>
            </div>

            <button
              type="button"
              onClick={handleUseGps}
              className="inline-flex items-center gap-1.5 text-xs font-semibold text-blue-700 hover:underline cursor-pointer"
            >
              <MapPin className="w-3.5 h-3.5" />
              Fill from Current GPS (or click directly on map)
            </button>

            <div>
              <label htmlFor="rep-location" className="block text-xs font-medium text-slate-700 mb-1">
                Location Name / Landmark
              </label>
              <input
                id="rep-location"
                type="text"
                required
                value={locationName}
                onChange={(e) => setLocationName(e.target.value)}
                placeholder="e.g., NH-75 Sakleshpur Curve 3"
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
              />
            </div>

            <div>
              <label htmlFor="rep-desc" className="block text-xs font-medium text-slate-700 mb-1">
                Hazard Description
              </label>
              <textarea
                id="rep-desc"
                rows={3}
                required
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="Describe road damage, obstruction, fallen tree, or waterlogging..."
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
              />
            </div>

            <div>
              <label htmlFor="rep-photo" className="block text-xs font-medium text-slate-700 mb-1">
                Optional Photograph (PNG / JPEG / WEBP, max 2 MB)
              </label>
              <label className="flex items-center gap-2 px-3 py-2 text-xs border border-dashed border-slate-300 rounded-lg cursor-pointer hover:bg-slate-50 text-slate-600">
                <Upload className="w-4 h-4" />
                <span>{photoDataUrl ? 'Photo attached' : 'Choose image file'}</span>
                <input
                  id="rep-photo"
                  type="file"
                  accept="image/png,image/jpeg,image/webp"
                  onChange={handleFileChange}
                  className="sr-only"
                />
              </label>
            </div>

            {error && (
              <p role="alert" className="text-xs text-red-700 bg-red-50 border border-red-200 p-2 rounded">
                {error}
              </p>
            )}
            {successMsg && (
              <p className="text-xs text-emerald-800 bg-emerald-50 border border-emerald-200 p-2 rounded">
                {successMsg}
              </p>
            )}

            <button
              type="submit"
              disabled={submitting}
              className="w-full py-2.5 px-4 text-sm font-semibold text-white bg-blue-700 hover:bg-blue-800 disabled:opacity-60 rounded-lg cursor-pointer"
            >
              {submitting ? 'Submitting...' : user ? 'Submit Hazard Report' : 'Sign In & Submit'}
            </button>
          </form>

          {/* Interactive Coordinate Picker Map */}
          <div className="lg:col-span-7 bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div className="px-4 py-2.5 border-b border-slate-200 text-xs text-slate-600 flex items-center justify-between">
              <span className="font-semibold text-slate-900">Click Map to Pin Hazard Coordinates</span>
              <span className="font-mono tabular-nums">
                {latitude.toFixed(5)}, {longitude.toFixed(5)}
              </span>
            </div>
            <div className="h-[380px]">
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
                pickMode={true}
                pickedCoords={{ lat: latitude, lng: longitude }}
                onPickCoordinates={(lat, lng) => {
                  setLatitude(lat);
                  setLongitude(lng);
                }}
              />
            </div>
          </div>
        </div>

        {/* User's Submitted Reports */}
        {user && (
          <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
            <h2 className="text-sm font-bold text-slate-900">My Submitted Reports</h2>
            {myReports.length === 0 ? (
              <p className="text-xs text-slate-500">You have not submitted any hazard reports yet.</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="border-b border-slate-200 text-slate-500">
                      <th className="py-2 pr-3 font-medium">Location</th>
                      <th className="py-2 px-3 font-medium">Category</th>
                      <th className="py-2 px-3 font-medium">Coordinates</th>
                      <th className="py-2 px-3 font-medium">Status</th>
                      <th className="py-2 pl-3 font-medium">Submitted</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {myReports.map((r) => (
                      <tr key={r.id}>
                        <td className="py-2.5 pr-3 font-medium text-slate-900">{r.locationName}</td>
                        <td className="py-2.5 px-3 text-slate-700">
                          {CATEGORY_LABELS[r.category]?.[lang] ?? r.category}
                        </td>
                        <td className="py-2.5 px-3 font-mono tabular-nums text-slate-600">
                          {r.latitude.toFixed(4)}, {r.longitude.toFixed(4)}
                        </td>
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
                        <td className="py-2.5 pl-3 font-mono tabular-nums text-slate-500">
                          {r.createdAt.slice(0, 10)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
