import { useMemo } from 'react';
import {
  ArrowUp,
  Check,
  CornerUpLeft,
  CornerUpRight,
  Flag,
  Navigation,
  RefreshCw,
  RotateCcw,
  Volume2,
  X,
} from 'lucide-react';
import { UI_TEXT } from '../i18n/translations';
import {
  buildStepByStepListState,
  formatDistanceCompact,
  formatTurnStepCopy,
  type UpcomingTurnStep,
} from '../services/navigationAlerts';
import type { LanguageCode, RouteAlternative, RouteManeuverStep } from '../types';

interface StepByStepPanelProps {
  route: RouteAlternative;
  nextTurn: UpcomingTurnStep | null;
  vehicleLat: number;
  vehicleLng: number;
  lang: LanguageCode;
  focusedStepId?: string | null;
  onFocusStep: (step: RouteManeuverStep) => void;
  onSpeakStep: (speechText: string) => void;
  onClose: () => void;
}

function StepIcon({
  type,
  modifier,
  tone = 'default',
}: {
  type: string;
  modifier?: string;
  tone?: 'white' | 'active' | 'passed' | 'default';
}) {
  const colorClass =
    tone === 'white'
      ? 'text-white'
      : tone === 'active'
      ? 'text-blue-700'
      : tone === 'passed'
      ? 'text-slate-400'
      : 'text-slate-700';

  if (tone === 'passed') {
    return <Check className={`w-4 h-4 shrink-0 ${colorClass}`} />;
  }
  if (type === 'arrive') {
    return <Flag className={`w-4 h-4 shrink-0 ${colorClass}`} />;
  }
  if (type === 'depart') {
    return <Navigation className={`w-4 h-4 shrink-0 ${colorClass}`} />;
  }
  if (type === 'roundabout' || type === 'rotary') {
    return <RefreshCw className={`w-4 h-4 shrink-0 ${colorClass}`} />;
  }
  if (modifier === 'uturn') {
    return <RotateCcw className={`w-4 h-4 shrink-0 ${colorClass}`} />;
  }
  if (modifier?.includes('left')) {
    return <CornerUpLeft className={`w-4 h-4 shrink-0 ${colorClass}`} />;
  }
  if (modifier?.includes('right')) {
    return <CornerUpRight className={`w-4 h-4 shrink-0 ${colorClass}`} />;
  }
  return <ArrowUp className={`w-4 h-4 shrink-0 ${colorClass}`} />;
}

export function StepByStepPanel({
  route,
  nextTurn,
  vehicleLat,
  vehicleLng,
  lang,
  focusedStepId,
  onFocusStep,
  onSpeakStep,
  onClose,
}: StepByStepPanelProps) {
  const t = UI_TEXT[lang];
  const steps = route.steps ?? [];

  const listState = useMemo(
    () =>
      buildStepByStepListState({
        driverLat: vehicleLat,
        driverLng: vehicleLng,
        polyline: route.geometry,
        steps,
      }),
    [route.geometry, steps, vehicleLat, vehicleLng]
  );

  const activeManeuver = nextTurn
    ? {
        step: nextTurn.step,
        remainingM: nextTurn.remainingM,
        banner: lang === 'kn' ? nextTurn.shortBannerKn : nextTurn.shortBannerEn,
        speech: lang === 'kn' ? nextTurn.speechKn : nextTurn.speechEn,
      }
    : listState.nextEntry
    ? {
        step: listState.nextEntry.step,
        remainingM: listState.nextEntry.distanceFromVehicleM,
        banner:
          lang === 'kn'
            ? formatTurnStepCopy(listState.nextEntry.step, listState.nextEntry.distanceFromVehicleM)
                .shortBannerKn
            : formatTurnStepCopy(listState.nextEntry.step, listState.nextEntry.distanceFromVehicleM)
                .shortBannerEn,
        speech:
          lang === 'kn'
            ? formatTurnStepCopy(listState.nextEntry.step, listState.nextEntry.distanceFromVehicleM)
                .speechKn
            : formatTurnStepCopy(listState.nextEntry.step, listState.nextEntry.distanceFromVehicleM)
                .speechEn,
      }
    : null;

  const isImmediate = Boolean(activeManeuver && activeManeuver.remainingM <= 65);

  return (
    <aside
      data-testid="step-by-step-panel"
      aria-label={t.directionsPanelTitle}
      className="w-full lg:w-[320px] xl:w-[340px] max-h-[360px] lg:max-h-none bg-white border-t lg:border-t-0 lg:border-l border-slate-200 flex flex-col min-h-0 shrink-0"
    >
      {/* Panel Header */}
      <div className="px-3.5 py-2.5 border-b border-slate-200 flex items-center justify-between gap-2 shrink-0 bg-slate-50/70">
        <div className="min-w-0">
          <h3 className="text-sm font-bold text-slate-900 truncate">
            {t.directionsPanelTitle}
          </h3>
          <p className="text-[11px] text-slate-600 truncate">
            {route.label}
          </p>
          <p className="text-[11px] text-slate-500 font-mono tabular-nums">
            {route.distanceKm} km · {listState.entries.length} {t.stepsCountSuffix}
          </p>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label={t.hideDirections}
          className="p-1.5 rounded-md text-slate-500 hover:text-slate-900 hover:bg-slate-200/70 transition-colors cursor-pointer shrink-0"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      {/* Prominent Distance-to-Next-Maneuver Card */}
      {activeManeuver && (
        <div
          data-testid="next-maneuver-card"
          className={`mx-3 mt-3 p-3 rounded-lg border shrink-0 ${
            isImmediate
              ? 'bg-emerald-700 border-emerald-800 text-white'
              : 'bg-slate-900 border-slate-900 text-white'
          }`}
        >
          <div className="flex items-center justify-between gap-2 text-[11px] uppercase tracking-wider text-slate-200">
            <span>{t.nextManeuverIn}</span>
            <span className="font-mono font-bold text-white tabular-nums">
              {formatDistanceCompact(activeManeuver.remainingM, lang)}
            </span>
          </div>

          <div className="mt-1.5 flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-md bg-white/15 flex items-center justify-center shrink-0">
              <StepIcon
                type={activeManeuver.step.type}
                modifier={activeManeuver.step.modifier}
                tone="white"
              />
            </div>
            <div className="min-w-0 flex-1">
              <p className="text-sm font-bold leading-snug truncate">{activeManeuver.banner}</p>
              <p className="text-xs text-slate-200 truncate">{activeManeuver.step.roadName}</p>
            </div>
            <button
              type="button"
              onClick={() => onSpeakStep(activeManeuver.speech)}
              aria-label="Speak next maneuver"
              className="w-8 h-8 rounded-md bg-white/10 hover:bg-white/20 flex items-center justify-center shrink-0 cursor-pointer transition-colors"
            >
              <Volume2 className="w-4 h-4 text-white" />
            </button>
          </div>
        </div>
      )}

      {/* Ordered Step-by-Step Instructions List */}
      <div className="flex-1 overflow-y-auto p-3 space-y-1.5">
        {listState.entries.length === 0 ? (
          <p className="text-xs text-slate-500 py-4 text-center">{t.noStepsAvailable}</p>
        ) : (
          <ol className="space-y-1.5">
            {listState.entries.map(({ step, status, distanceFromVehicleM }) => {
              const isNext = status === 'next';
              const isPassed = status === 'passed';
              const isFocused = focusedStepId === step.id;
              const copy = formatTurnStepCopy(step, distanceFromVehicleM);
              const instruction = lang === 'kn' ? step.instructionKn : step.instructionEn;
              const distanceToTurnLabel =
                distanceFromVehicleM <= 5
                  ? lang === 'kn'
                    ? 'ಈಗ'
                    : 'Now'
                  : lang === 'kn'
                  ? `${formatDistanceCompact(distanceFromVehicleM, lang)} ನಲ್ಲಿ`
                  : `in ${formatDistanceCompact(distanceFromVehicleM, lang)}`;

              const segmentLengthLabel =
                step.stepDistanceM > 0 ? formatDistanceCompact(step.stepDistanceM, lang) : '';

              return (
                <li key={step.id}>
                  <div
                    aria-current={isNext ? 'step' : undefined}
                    className={`w-full p-2 rounded-lg border transition-colors flex items-start gap-1.5 ${
                      isNext
                        ? 'bg-blue-50 border-blue-400 shadow-xs'
                        : isFocused
                        ? 'bg-slate-100 border-slate-400'
                        : isPassed
                        ? 'bg-slate-50/70 border-slate-200/70 opacity-60'
                        : 'bg-white border-slate-200 hover:border-slate-300 hover:bg-slate-50'
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => onFocusStep(step)}
                      className="flex-1 min-w-0 text-left flex items-start gap-2.5 p-0.5 cursor-pointer"
                    >
                      <div
                        className={`mt-0.5 w-7 h-7 rounded-md flex items-center justify-center shrink-0 ${
                          isNext
                            ? 'bg-blue-100'
                            : isPassed
                            ? 'bg-slate-200/80'
                            : 'bg-slate-100'
                        }`}
                      >
                        <StepIcon
                          type={step.type}
                          modifier={step.modifier}
                          tone={isNext ? 'active' : isPassed ? 'passed' : 'default'}
                        />
                      </div>

                      <div className="min-w-0 flex-1">
                        <div className="flex items-center justify-between gap-2">
                          <span
                            className={`text-xs font-semibold leading-snug ${
                              isPassed ? 'line-through text-slate-500' : 'text-slate-900'
                            }`}
                          >
                            {instruction}
                          </span>
                          {!isPassed && (
                            <span
                              className={`text-[11px] font-mono tabular-nums whitespace-nowrap shrink-0 ${
                                isNext ? 'font-bold text-blue-700' : 'text-slate-600'
                              }`}
                            >
                              {distanceToTurnLabel}
                            </span>
                          )}
                        </div>

                        <div className="mt-0.5 flex items-center justify-between gap-2 text-[11px] text-slate-500">
                          <span className="truncate">{step.roadName}</span>
                          {segmentLengthLabel && (
                            <span className="font-mono tabular-nums whitespace-nowrap shrink-0">
                              {segmentLengthLabel}
                            </span>
                          )}
                        </div>
                      </div>
                    </button>

                    <button
                      type="button"
                      aria-label={`Read step ${step.index + 1}`}
                      onClick={() => onSpeakStep(lang === 'kn' ? copy.speechKn : copy.speechEn)}
                      className="p-1.5 rounded text-slate-400 hover:text-blue-700 hover:bg-blue-50 shrink-0 cursor-pointer"
                    >
                      <Volume2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </li>
              );
            })}
          </ol>
        )}
      </div>
    </aside>
  );
}
