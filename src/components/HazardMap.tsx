import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  AdvancedMarker,
  InfoWindow,
  Map as GoogleMap,
  useAdvancedMarkerRef,
  useMap,
  type MapMouseEvent,
} from '@vis.gl/react-google-maps';
import { CATEGORY_LABELS } from '../i18n/translations';
import type { FuelStationPlace } from '../server/routing';
import type {
  HazardCategory,
  HazardRecord,
  LanguageCode,
  RouteAlternative,
} from '../types';
import { useMapsAvailability } from './PlacesAutocompleteInput';

export interface MapLayerVisibility {
  blackspots: boolean;
  roadHazards: boolean;
  construction: boolean;
  hillGhat: boolean;
  candidateReports: boolean;
  routeInfo: boolean;
}

interface HazardMapProps {
  hazards: HazardRecord[];
  routes: RouteAlternative[];
  selectedRouteId: string | null;
  onSelectRoute?: (routeId: string) => void;
  vehiclePos: { lat: number; lng: number; heading?: number | null } | null;
  originPos: { lat: number; lng: number; name: string } | null;
  destinationPos: { lat: number; lng: number; name: string } | null;
  fuelStations?: FuelStationPlace[];
  layers: MapLayerVisibility;
  lang: LanguageCode;
  pickMode?: boolean;
  pickedCoords?: { lat: number; lng: number } | null;
  onPickCoordinates?: (lat: number, lng: number) => void;
  focusedPoint?: { lat: number; lng: number; title: string; subtitle?: string } | null;
  heightClass?: string;
}

type InfoPopupContent =
  | { kind: 'hazard'; hazard: HazardRecord }
  | { kind: 'simple'; title: string; subtitle?: string };

interface SelectedMarkerState {
  id: string;
  marker: google.maps.marker.AdvancedMarkerElement;
  content: InfoPopupContent;
}

const HILL_GHAT_CATEGORIES = new Set<HazardCategory>([
  'hairpin_bend',
  'steep_hill',
  'landslide_prone',
  'fog_prone',
]);

function getCategoryVisual(category: HazardCategory): {
  bg: string;
  symbol: string;
} {
  switch (category) {
    case 'accident_blackspot':
      return { bg: '#b91c1c', symbol: '!' };
    case 'dangerous_intersection':
      return { bg: '#dc2626', symbol: '+' };
    case 'sharp_curve':
      return { bg: '#ea580c', symbol: '↱' };
    case 'hairpin_bend':
      return { bg: '#c2410c', symbol: '↺' };
    case 'steep_hill':
      return { bg: '#7c2d12', symbol: '▲' };
    case 'blind_crossing':
      return { bg: '#d97706', symbol: '⚠' };
    case 'road_construction':
      return { bg: '#ca8a04', symbol: '⚒' };
    case 'landslide_prone':
      return { bg: '#991b1b', symbol: '⛰' };
    case 'fog_prone':
      return { bg: '#475569', symbol: '☁' };
    case 'pothole':
      return { bg: '#78350f', symbol: '◎' };
    case 'narrow_bridge':
      return { bg: '#0369a1', symbol: '⊓' };
    case 'railway_crossing':
      return { bg: '#1e293b', symbol: '✕' };
    case 'waterlogging':
      return { bg: '#0284c7', symbol: '≈' };
    case 'animal_crossing':
      return { bg: '#15803d', symbol: '🦌' };
    case 'school_zone':
      return { bg: '#1d4ed8', symbol: 'S' };
    default:
      return { bg: '#475569', symbol: '•' };
  }
}

function AdvancedMarkerWithRef({
  position,
  zIndex,
  title,
  onMarkerSelect,
  children,
}: {
  position: { lat: number; lng: number };
  zIndex?: number;
  title?: string;
  onMarkerSelect: (marker: google.maps.marker.AdvancedMarkerElement) => void;
  children: ReactNode;
}) {
  const [markerRef, marker] = useAdvancedMarkerRef();

  return (
    <AdvancedMarker
      ref={markerRef}
      position={position}
      zIndex={zIndex}
      title={title}
      onClick={() => {
        if (marker) {
          onMarkerSelect(marker);
        }
      }}
    >
      {children}
    </AdvancedMarker>
  );
}

function RoutePolylinesOverlay({
  routes,
  selectedRouteId,
  showRoutes,
  onSelectRoute,
  focusedPoint,
  vehiclePos,
}: {
  routes: RouteAlternative[];
  selectedRouteId: string | null;
  showRoutes: boolean;
  onSelectRoute?: (routeId: string) => void;
  focusedPoint?: { lat: number; lng: number; title: string; subtitle?: string } | null;
  vehiclePos: { lat: number; lng: number; heading?: number | null } | null;
}) {
  const map = useMap();
  const polylinesRef = useRef<google.maps.Polyline[]>([]);
  const lastFittedKeyRef = useRef<string>('');
  const centeredVehicleRef = useRef<string>('');

  useEffect(() => {
    for (const pl of polylinesRef.current) {
      pl.setMap(null);
    }
    polylinesRef.current = [];

    if (!map || !showRoutes || routes.length === 0) return;

    const ordered = [...routes].sort((a, b) =>
      a.id === selectedRouteId ? 1 : b.id === selectedRouteId ? -1 : 0
    );

    const bounds = new google.maps.LatLngBounds();
    let hasSelectedBounds = false;

    for (const route of ordered) {
      if (route.geometry.length < 2) continue;
      const isSelected = route.id === selectedRouteId;
      const strokeColor = isSelected
        ? route.strategy === 'lowest_risk'
          ? '#15803d'
          : '#1d4ed8'
        : '#64748b';

      const path = route.geometry.map(([lat, lng]) => ({ lat, lng }));
      const polyline = new google.maps.Polyline({
        path,
        geodesic: true,
        strokeColor,
        strokeOpacity: isSelected ? 0.92 : 0.52,
        strokeWeight: isSelected ? 6 : 4,
        zIndex: isSelected ? 20 : 10,
        clickable: true,
        map,
      });

      polyline.addListener('click', () => {
        onSelectRoute?.(route.id);
      });

      polylinesRef.current.push(polyline);

      if (isSelected) {
        for (const pt of path) {
          bounds.extend(pt);
        }
        hasSelectedBounds = true;
      }
    }

    const fitKey = `${selectedRouteId ?? ''}:${routes.map((r) => r.id).join(',')}`;
    if (hasSelectedBounds && fitKey !== lastFittedKeyRef.current) {
      lastFittedKeyRef.current = fitKey;
      map.fitBounds(bounds, { top: 84, right: 36, bottom: 36, left: 36 });
    }

    return () => {
      for (const pl of polylinesRef.current) {
        pl.setMap(null);
      }
      polylinesRef.current = [];
    };
  }, [map, routes, selectedRouteId, showRoutes, onSelectRoute]);

  useEffect(() => {
    if (!map || routes.length > 0 || focusedPoint || !vehiclePos) return;
    const key = `${vehiclePos.lat.toFixed(4)},${vehiclePos.lng.toFixed(4)}`;
    if (centeredVehicleRef.current === key) return;
    centeredVehicleRef.current = key;
    map.panTo({ lat: vehiclePos.lat, lng: vehiclePos.lng });
    const currentZoom = map.getZoom() ?? 8;
    if (currentZoom < 12) {
      map.setZoom(13);
    }
  }, [map, routes.length, focusedPoint, vehiclePos]);

  useEffect(() => {
    if (!map || !focusedPoint) return;
    map.panTo({ lat: focusedPoint.lat, lng: focusedPoint.lng });
    const currentZoom = map.getZoom() ?? 8;
    if (currentZoom < 14) {
      map.setZoom(14);
    }
  }, [map, focusedPoint]);

  return null;
}

export function HazardMap({
  hazards,
  routes,
  selectedRouteId,
  onSelectRoute,
  vehiclePos,
  originPos,
  destinationPos,
  fuelStations = [],
  layers,
  lang,
  pickMode = false,
  pickedCoords = null,
  onPickCoordinates,
  focusedPoint = null,
  heightClass = 'h-full',
}: HazardMapProps) {
  const { ready, hasKey } = useMapsAvailability();
  const [selectedAnchor, setSelectedAnchor] = useState<SelectedMarkerState | null>(null);

  const visibleHazards = useMemo(() => {
    return hazards.filter((h) => {
      const isCandidateOrUnverified = h.verificationStatus !== 'verified';
      if (isCandidateOrUnverified && !layers.candidateReports) return false;
      if (h.category === 'accident_blackspot') return layers.blackspots;
      if (h.category === 'road_construction') return layers.construction;
      if (HILL_GHAT_CATEGORIES.has(h.category)) return layers.hillGhat;
      return layers.roadHazards;
    });
  }, [hazards, layers]);

  const handleMapClick = useCallback(
    (ev: MapMouseEvent) => {
      setSelectedAnchor(null);
      if (pickMode && onPickCoordinates && ev.detail.latLng) {
        onPickCoordinates(
          Number(ev.detail.latLng.lat.toFixed(5)),
          Number(ev.detail.latLng.lng.toFixed(5))
        );
      }
    },
    [onPickCoordinates, pickMode]
  );

  if (!ready) {
    return (
      <div
        data-testid="hazard-map"
        className={`relative w-full ${heightClass} bg-slate-100 flex items-center justify-center text-xs text-slate-600`}
      >
        Loading Google Maps...
      </div>
    );
  }

  if (!hasKey) {
    return (
      <div
        data-testid="hazard-map"
        className={`relative w-full ${heightClass} bg-slate-100 flex items-center justify-center p-4 text-center text-xs text-slate-600`}
      >
        Google Maps API key is not configured for this workspace. Route planning and hazard telemetry remain active in the side panel.
      </div>
    );
  }

  const mapCenter = vehiclePos
    ? { lat: vehiclePos.lat, lng: vehiclePos.lng }
    : originPos
    ? { lat: originPos.lat, lng: originPos.lng }
    : pickedCoords
    ? { lat: pickedCoords.lat, lng: pickedCoords.lng }
    : { lat: 13.08, lng: 76.65 };

  return (
    <div
      data-testid="hazard-map"
      className={`relative w-full ${heightClass} bg-slate-200 overflow-hidden ${
        pickMode ? 'cursor-crosshair' : ''
      }`}
    >
      <GoogleMap
        mapId="DEMO_MAP_ID"
        defaultCenter={mapCenter}
        defaultZoom={vehiclePos || originPos ? 13 : 7}
        gestureHandling="greedy"
        mapTypeControl={false}
        streetViewControl={false}
        fullscreenControl={false}
        clickableIcons={false}
        internalUsageAttributionIds={['gmp_mcp_codeassist_v1_aistudio']}
        style={{ width: '100%', height: '100%' }}
        onClick={handleMapClick}
      >
        <RoutePolylinesOverlay
          routes={routes}
          selectedRouteId={selectedRouteId}
          showRoutes={layers.routeInfo}
          onSelectRoute={onSelectRoute}
          focusedPoint={focusedPoint}
          vehiclePos={vehiclePos}
        />

        {/* Hazard Markers */}
        {visibleHazards.map((h) => {
          const vis = getCategoryVisual(h.category);
          const isUnverified = h.verificationStatus !== 'verified';
          return (
            <AdvancedMarkerWithRef
              key={`hazard-${h.id}`}
              position={{ lat: h.latitude, lng: h.longitude }}
              zIndex={h.riskLevel === 'CRITICAL' ? 40 : 25}
              title={h.locationName}
              onMarkerSelect={(marker) =>
                setSelectedAnchor({
                  id: `hazard-${h.id}`,
                  marker,
                  content: { kind: 'hazard', hazard: h },
                })
              }
            >
              <div
                className="w-7 h-7 rounded-full text-white flex items-center justify-center text-xs font-bold shadow-md"
                style={{
                  backgroundColor: vis.bg,
                  opacity: isUnverified ? 0.82 : 1,
                  border: isUnverified ? '2px dashed #ffffff' : '2px solid #ffffff',
                }}
              >
                {vis.symbol}
              </div>
            </AdvancedMarkerWithRef>
          );
        })}

        {/* Origin Marker */}
        {originPos && (
          <AdvancedMarkerWithRef
            position={{ lat: originPos.lat, lng: originPos.lng }}
            zIndex={60}
            title={`Start: ${originPos.name}`}
            onMarkerSelect={(marker) =>
              setSelectedAnchor({
                id: 'origin-pin',
                marker,
                content: { kind: 'simple', title: `Start: ${originPos.name}` },
              })
            }
          >
            <div className="w-7 h-7 rounded-lg bg-slate-900 text-white border-2 border-white shadow-md flex items-center justify-center text-xs font-bold">
              A
            </div>
          </AdvancedMarkerWithRef>
        )}

        {/* Destination Marker */}
        {destinationPos && (
          <AdvancedMarkerWithRef
            position={{ lat: destinationPos.lat, lng: destinationPos.lng }}
            zIndex={60}
            title={`Destination: ${destinationPos.name}`}
            onMarkerSelect={(marker) =>
              setSelectedAnchor({
                id: 'dest-pin',
                marker,
                content: { kind: 'simple', title: `Destination: ${destinationPos.name}` },
              })
            }
          >
            <div className="w-7 h-7 rounded-lg bg-red-700 text-white border-2 border-white shadow-md flex items-center justify-center text-xs font-bold">
              B
            </div>
          </AdvancedMarkerWithRef>
        )}

        {/* Fuel Station Markers */}
        {fuelStations.map((st, idx) => (
          <AdvancedMarkerWithRef
            key={`fuel-${idx}-${st.latitude}-${st.longitude}`}
            position={{ lat: st.latitude, lng: st.longitude }}
            zIndex={50}
            title={st.name}
            onMarkerSelect={(marker) =>
              setSelectedAnchor({
                id: `fuel-${idx}`,
                marker,
                content: {
                  kind: 'simple',
                  title: st.name,
                  subtitle: `${st.distanceKm} km away (${st.source})`,
                },
              })
            }
          >
            <div className="w-7 h-7 rounded-lg bg-sky-600 text-white border-2 border-white shadow-md flex items-center justify-center text-xs font-bold">
              ⛽
            </div>
          </AdvancedMarkerWithRef>
        ))}

        {/* Current Location / Vehicle GPS Arrow Marker */}
        {vehiclePos && (
          <AdvancedMarkerWithRef
            position={{ lat: vehiclePos.lat, lng: vehiclePos.lng }}
            zIndex={900}
            title="Current Location"
            onMarkerSelect={(marker) =>
              setSelectedAnchor({
                id: 'vehicle-gps',
                marker,
                content: {
                  kind: 'simple',
                  title: routes.length > 0 ? 'Vehicle GPS' : 'Current Location',
                  subtitle: `Lat: ${vehiclePos.lat.toFixed(5)}, Lng: ${vehiclePos.lng.toFixed(5)}`,
                },
              })
            }
          >
            <div
              className="w-8 h-8 rounded-full bg-blue-700 border-[3px] border-white shadow-lg flex items-center justify-center"
              style={{
                transform: `rotate(${typeof vehiclePos.heading === 'number' ? vehiclePos.heading : 0}deg)`,
              }}
            >
              <svg width="16" height="16" viewBox="0 0 24 24" fill="white" aria-hidden="true">
                <path d="M12 2L4.5 20.29l.71.71L12 18l6.79 3 .71-.71z" />
              </svg>
            </div>
          </AdvancedMarkerWithRef>
        )}

        {/* Picked Coordinate Pin (Report Hazard View) */}
        {pickedCoords && (
          <AdvancedMarkerWithRef
            position={{ lat: pickedCoords.lat, lng: pickedCoords.lng }}
            zIndex={850}
            title="Selected Hazard Pin"
            onMarkerSelect={(marker) =>
              setSelectedAnchor({
                id: 'picked-pin',
                marker,
                content: {
                  kind: 'simple',
                  title: 'Selected Hazard Pin',
                  subtitle: `${pickedCoords.lat.toFixed(5)}, ${pickedCoords.lng.toFixed(5)}`,
                },
              })
            }
          >
            <div className="w-7 h-7 rounded-lg bg-blue-700 text-white border-2 border-white shadow-md flex items-center justify-center text-sm font-bold">
              +
            </div>
          </AdvancedMarkerWithRef>
        )}

        {/* Focused Maneuver / Alert Pin */}
        {focusedPoint && (
          <AdvancedMarkerWithRef
            position={{ lat: focusedPoint.lat, lng: focusedPoint.lng }}
            zIndex={950}
            title={focusedPoint.title}
            onMarkerSelect={(marker) =>
              setSelectedAnchor({
                id: 'focused-pin',
                marker,
                content: {
                  kind: 'simple',
                  title: focusedPoint.title,
                  subtitle: focusedPoint.subtitle,
                },
              })
            }
          >
            <div className="w-7 h-7 rounded-lg bg-teal-700 text-white border-2 border-white shadow-md flex items-center justify-center text-xs font-bold">
              ★
            </div>
          </AdvancedMarkerWithRef>
        )}

        {/* Anchored InfoWindow */}
        {selectedAnchor && (
          <InfoWindow
            anchor={selectedAnchor.marker}
            pixelOffset={[0, -4]}
            onCloseClick={() => setSelectedAnchor(null)}
          >
            {selectedAnchor.content.kind === 'hazard' ? (
              <div className="text-xs leading-relaxed text-slate-900 max-w-[260px]">
                <p className="font-bold text-sm mb-1">{selectedAnchor.content.hazard.locationName}</p>
                <p className="text-slate-600 mb-1.5">
                  {CATEGORY_LABELS[selectedAnchor.content.hazard.category]?.[lang] ??
                    selectedAnchor.content.hazard.category}{' '}
                  · Risk: <strong>{selectedAnchor.content.hazard.riskLevel}</strong>
                </p>
                <div className="text-[11px] text-slate-700 space-y-0.5 mb-1.5">
                  <div>
                    <strong>Location:</strong> {selectedAnchor.content.hazard.district},{' '}
                    {selectedAnchor.content.hazard.state}
                  </div>
                  <div>
                    <strong>Warning Distance:</strong>{' '}
                    {selectedAnchor.content.hazard.warningDistanceM} m
                  </div>
                  <div>
                    <strong>Status:</strong>{' '}
                    {selectedAnchor.content.hazard.verificationStatus === 'verified'
                      ? 'Verified'
                      : selectedAnchor.content.hazard.verificationStatus === 'candidate_unverified'
                      ? 'Candidate (Unverified)'
                      : selectedAnchor.content.hazard.verificationStatus}
                  </div>
                  <div>
                    <strong>Last Updated:</strong>{' '}
                    {selectedAnchor.content.hazard.updatedAt.slice(0, 10)}
                  </div>
                </div>
                <div className="pt-1.5 border-t border-slate-200 text-slate-800">
                  {lang === 'kn'
                    ? selectedAnchor.content.hazard.safetyInstructionKn
                    : selectedAnchor.content.hazard.safetyInstructionEn}
                </div>
              </div>
            ) : (
              <div className="text-xs text-slate-900 max-w-[240px]">
                <p className="font-bold">{selectedAnchor.content.title}</p>
                {selectedAnchor.content.subtitle && (
                  <p className="text-slate-600 mt-0.5">{selectedAnchor.content.subtitle}</p>
                )}
              </div>
            )}
          </InfoWindow>
        )}
      </GoogleMap>
    </div>
  );
}
