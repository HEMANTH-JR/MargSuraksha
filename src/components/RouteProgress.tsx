import { useMemo } from 'react';
import { AlertTriangle, Navigation } from 'lucide-react';
import { CATEGORY_LABELS, UI_TEXT } from '../i18n/translations';
import { computeRouteProgress } from '../services/geo';
import type { LanguageCode, RouteAlternative } from '../types';

interface RouteProgressProps {
  route: RouteAlternative;
  originName: string;
  destinationName: string;
  vehicleLat: number;
  vehicleLng: number;
  lang: LanguageCode;
}

function formatEta(minutes: number, lang: LanguageCode, arrivedLabel: string, leftSuffix: string): string {
  if (minutes <= 0) return arrivedLabel;
  const hrs = Math.floor(minutes / 60);
  const mins = minutes % 60;
  if (hrs > 0) {
    return `${hrs}h ${mins}m ${leftSuffix}`;
  }
  return lang === 'kn' ? `${mins} ನಿ ${leftSuffix}` : `${mins}m ${leftSuffix}`;
}

function formatDistanceAhead(distanceM: number, aheadSuffix: string): string {
  if (distanceM < 1000) {
    return `${distanceM} m ${aheadSuffix}`;
  }
  return `${(distanceM / 1000).toFixed(1)} km ${aheadSuffix}`;
}

export function RouteProgress({
  route,
  originName,
  destinationName,
  vehicleLat,
  vehicleLng,
  lang,
}: RouteProgressProps) {
  const t = UI_TEXT[lang];

  const progress = useMemo(
    () =>
      computeRouteProgress({
        vehicleLat,
        vehicleLng,
        polyline: route.geometry,
        totalDistanceKm: route.distanceKm,
        totalDurationMin: route.durationMin,
        hazardsOnRoute: route.hazardsOnRoute,
      }),
    [route.distanceKm, route.durationMin, route.geometry, route.hazardsOnRoute, vehicleLat, vehicleLng]
  );

  const etaText = formatEta(
    progress.etaRemainingMin,
    lang,
    t.arrivedLabel,
    t.etaLeftSuffix
  );

  const distinctUpcomingTypes = useMemo(() => {
    const seen = new Set<string>();
    const labels: string[] = [];
    for (const item of progress.upcomingHazards) {
      const label = CATEGORY_LABELS[item.category]?.[lang] ?? item.category;
      if (!seen.has(label)) {
        seen.add(label);
        labels.push(label);
      }
      if (labels.length >= 4) break;
    }
    return labels;
  }, [lang, progress.upcomingHazards]);

  const nextHazard = progress.nextUpcomingHazard;
  const nextCategoryLabel = nextHazard
    ? CATEGORY_LABELS[nextHazard.category]?.[lang] ?? nextHazard.category
    : null;

  return (
    <div
      data-testid="route-progress"
      className="p-3 rounded-lg border border-slate-200 bg-slate-50/70 space-y-2.5"
    >
      <div className="flex items-center justify-between gap-2 text-xs">
        <span className="font-semibold text-slate-900">{t.routeProgressTitle}</span>
        <span className="font-mono tabular-nums text-slate-700">
          <strong className="text-blue-700">{progress.progressPercent}%</strong>
          <span aria-hidden="true"> · </span>
          <span>{etaText}</span>
        </span>
      </div>

      {/* Linear Corridor Track */}
      <div className="relative pt-1 pb-1">
        <div
          role="progressbar"
          aria-label={t.routeProgressTitle}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={progress.progressPercent}
          className="relative h-2 w-full rounded-full bg-slate-200 overflow-visible"
        >
          {/* Filled progress bar */}
          <div
            className="h-full rounded-full bg-blue-700 transition-all duration-200 motion-reduce:transition-none"
            style={{ width: `${progress.progressPercent}%` }}
          />

          {/* Origin anchor dot */}
          <span
            aria-hidden="true"
            className="absolute top-1/2 left-0 -translate-y-1/2 -translate-x-1/2 w-2.5 h-2.5 rounded-full bg-slate-900 border-2 border-white"
          />

          {/* Verified hazard markers positioned proportionally along the corridor */}
          {progress.hazardMarkers.map((hm) => {
            const dotColor = hm.passed
              ? 'bg-slate-400'
              : hm.approaching || hm.riskLevel === 'CRITICAL'
              ? 'bg-red-600'
              : hm.riskLevel === 'HIGH'
              ? 'bg-amber-600'
              : 'bg-amber-500';
            const catLabel = CATEGORY_LABELS[hm.category]?.[lang] ?? hm.category;
            return (
              <span
                key={hm.id}
                title={`${catLabel}: ${hm.locationName} (${hm.riskLevel})`}
                aria-hidden="true"
                className={`absolute top-1/2 -translate-y-1/2 -translate-x-1/2 w-2.5 h-2.5 rounded-full ring-1 ring-white ${dotColor}`}
                style={{ left: `${Math.round(hm.fraction * 1000) / 10}%` }}
              />
            );
          })}

          {/* Destination anchor dot */}
          <span
            aria-hidden="true"
            className="absolute top-1/2 right-0 -translate-y-1/2 translate-x-1/2 w-2.5 h-2.5 rounded-full bg-emerald-700 border-2 border-white"
          />

          {/* Dynamic vehicle position indicator */}
          <span
            data-testid="route-progress-marker"
            aria-hidden="true"
            className="absolute top-1/2 -translate-y-1/2 -translate-x-1/2 w-5 h-5 rounded-full bg-blue-700 text-white border-2 border-white shadow-sm flex items-center justify-center transition-all duration-200 motion-reduce:transition-none"
            style={{ left: `${progress.progressPercent}%` }}
          >
            <Navigation className="w-2.5 h-2.5 rotate-90" />
          </span>
        </div>
      </div>

      {/* Endpoint labels */}
      <div className="flex items-center justify-between gap-3 text-[11px] font-medium text-slate-700">
        <span className="truncate max-w-[46%]" title={originName}>
          {originName}
        </span>
        <span className="truncate max-w-[46%] text-right" title={destinationName}>
          {destinationName}
        </span>
      </div>

      {/* Tabular distance metrics */}
      <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-slate-600 font-mono tabular-nums pt-1 border-t border-slate-200/80">
        <span>
          {t.coveredLabel}: {progress.distanceCoveredKm.toFixed(1)} km
        </span>
        <span aria-hidden="true">·</span>
        <span>
          {t.remainingLabel}: {progress.distanceRemainingKm.toFixed(1)} km
        </span>
        <span aria-hidden="true">·</span>
        <span>{progress.totalDistanceKm.toFixed(1)} km</span>
      </div>

      {/* Approaching & upcoming hazard types surfaced dynamically along the track */}
      <div
        data-testid="route-progress-upcoming"
        className={`pt-1.5 border-t border-slate-200/80 text-[11px] space-y-0.5 ${
          nextHazard?.approaching ? 'text-amber-950' : 'text-slate-700'
        }`}
      >
        {nextHazard && nextCategoryLabel ? (
          <>
            <div className="flex items-center justify-between gap-2">
              <span
                className={`inline-flex items-center gap-1 font-semibold ${
                  nextHazard.approaching ? 'text-amber-800' : 'text-slate-900'
                }`}
              >
                {nextHazard.approaching && <AlertTriangle className="w-3 h-3 shrink-0" />}
                <span>
                  {nextHazard.approaching ? t.approachingPrefix : t.nextHazardPrefix}:{' '}
                  {nextCategoryLabel}
                </span>
              </span>
              <span className="font-mono tabular-nums whitespace-nowrap text-slate-700">
                {formatDistanceAhead(nextHazard.remainingM, t.aheadSuffix)}
              </span>
            </div>
            <p className="text-slate-600 truncate">
              {nextHazard.locationName} · {nextHazard.riskLevel}
            </p>
            {distinctUpcomingTypes.length > 1 && (
              <p className="text-slate-500 leading-snug">
                {t.aheadTypesPrefix}: {distinctUpcomingTypes.join(' · ')}
              </p>
            )}
          </>
        ) : (
          <p className="text-emerald-800 font-medium">{t.clearRouteAhead}</p>
        )}
      </div>

      {progress.isOffRoute && (
        <p className="text-[11px] font-medium text-amber-800">
          {t.offRouteLabel} {(progress.offRouteDistanceM / 1000).toFixed(1)} km
        </p>
      )}
    </div>
  );
}
