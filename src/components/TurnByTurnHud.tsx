import {
  AlertTriangle,
  ArrowUp,
  CornerUpLeft,
  CornerUpRight,
  Flag,
  RefreshCw,
  RotateCcw,
  Volume2,
} from 'lucide-react';
import type { NearbyHazardAlert } from '../services/geo';
import type { UpcomingTurnStep } from '../services/navigationAlerts';
import type { LanguageCode } from '../types';

interface TurnByTurnHudProps {
  nextTurn: UpcomingTurnStep | null;
  nextTerrainAlert: NearbyHazardAlert | null;
  lang: LanguageCode;
  onSpeakCurrent: () => void;
}

function TurnDirectionIcon({ type, modifier }: { type: string; modifier?: string }) {
  if (type === 'arrive') {
    return <Flag className="w-6 h-6 text-white shrink-0" />;
  }
  if (type === 'roundabout' || type === 'rotary') {
    return <RefreshCw className="w-6 h-6 text-white shrink-0" />;
  }
  if (modifier === 'uturn') {
    return <RotateCcw className="w-6 h-6 text-white shrink-0" />;
  }
  if (modifier?.includes('left')) {
    return <CornerUpLeft className="w-6 h-6 text-white shrink-0" />;
  }
  if (modifier?.includes('right')) {
    return <CornerUpRight className="w-6 h-6 text-white shrink-0" />;
  }
  return <ArrowUp className="w-6 h-6 text-white shrink-0" />;
}

export function TurnByTurnHud({
  nextTurn,
  nextTerrainAlert,
  lang,
  onSpeakCurrent,
}: TurnByTurnHudProps) {
  if (!nextTurn && !nextTerrainAlert) return null;

  const isImmediateTurn = Boolean(nextTurn && nextTurn.remainingM <= 65);
  const terrainDistLabel = nextTerrainAlert
    ? nextTerrainAlert.distanceM < 1000
      ? `${nextTerrainAlert.distanceM} m`
      : `${(nextTerrainAlert.distanceM / 1000).toFixed(1)} km`
    : '';

  const terrainTypeLabel = nextTerrainAlert
    ? nextTerrainAlert.group === 'curve'
      ? lang === 'kn'
        ? 'ತಿರುವು'
        : 'Curve'
      : nextTerrainAlert.group === 'crossing'
      ? lang === 'kn'
        ? 'ಕ್ರಾಸಿಂಗ್'
        : 'Crossing'
      : nextTerrainAlert.group === 'hill'
      ? lang === 'kn'
        ? 'ಬೆಟ್ಟ / ಘಾಟ್'
        : 'Hill / Ghat'
      : lang === 'kn'
      ? 'ಅಪಾಯ'
      : 'Hazard'
    : '';

  return (
    <div
      data-testid="turn-by-turn-hud"
      className="absolute top-3 left-3 right-3 sm:right-auto sm:w-[360px] z-20 rounded-lg shadow-lg overflow-hidden border border-slate-900/20 bg-white pointer-events-auto"
    >
      {nextTurn && (
        <div
          className={`px-3 py-2.5 flex items-center gap-3 text-white ${
            isImmediateTurn ? 'bg-emerald-700' : 'bg-slate-900'
          }`}
        >
          <div className="w-10 h-10 rounded-md bg-white/15 flex items-center justify-center shrink-0">
            <TurnDirectionIcon type={nextTurn.step.type} modifier={nextTurn.step.modifier} />
          </div>

          <div className="min-w-0 flex-1">
            <p className="text-sm font-bold leading-snug tracking-tight truncate">
              {lang === 'kn' ? nextTurn.shortBannerKn : nextTurn.shortBannerEn}
            </p>
            <p className="text-xs text-slate-200 truncate">
              {nextTurn.step.roadName}
            </p>
          </div>

          <button
            type="button"
            onClick={onSpeakCurrent}
            title={lang === 'kn' ? 'ಸೂಚನೆ ಕೇಳಿಸಿ' : 'Speak navigation alert'}
            aria-label="Speak current navigation alert"
            className="w-8 h-8 rounded-md bg-white/10 hover:bg-white/20 flex items-center justify-center shrink-0 cursor-pointer transition-colors"
          >
            <Volume2 className="w-4 h-4 text-white" />
          </button>
        </div>
      )}

      {nextTerrainAlert && (
        <div
          className={`px-3 py-1.5 flex items-center gap-2 text-xs border-t ${
            nextTerrainAlert.isImminent
              ? 'bg-amber-50 border-amber-200 text-amber-950'
              : 'bg-slate-50 border-slate-200 text-slate-800'
          }`}
        >
          <AlertTriangle
            className={`w-3.5 h-3.5 shrink-0 ${
              nextTerrainAlert.isImminent || nextTerrainAlert.hazard.riskLevel === 'CRITICAL'
                ? 'text-red-600'
                : 'text-amber-600'
            }`}
          />
          <span className="font-semibold whitespace-nowrap">
            {terrainTypeLabel} · {terrainDistLabel}:
          </span>
          <span className="truncate">{nextTerrainAlert.hazard.locationName}</span>
        </div>
      )}
    </div>
  );
}
