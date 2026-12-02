import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { useMapsLibrary } from '@vis.gl/react-google-maps';

export interface MapsAvailabilityState {
  ready: boolean;
  hasKey: boolean;
}

export const MapsAvailabilityContext = createContext<MapsAvailabilityState>({
  ready: false,
  hasKey: false,
});

export function useMapsAvailability(): MapsAvailabilityState {
  return useContext(MapsAvailabilityContext);
}

export interface SelectedPlaceCoords {
  lat: number;
  lng: number;
  name: string;
}

interface PlacesAutocompleteInputProps {
  id: string;
  value: string;
  placeholder?: string;
  className?: string;
  onChangeText: (text: string) => void;
  onSelectPlace: (place: SelectedPlaceCoords) => void;
}

function isQuotaError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err ?? '');
  return (
    msg.includes('RESOURCE_EXHAUSTED') ||
    msg.includes('OVER_QUERY_LIMIT') ||
    msg.includes('429') ||
    msg.includes('OverQuota')
  );
}

function PlacesSuggestionsInputInner({
  id,
  value,
  placeholder,
  className,
  onChangeText,
  onSelectPlace,
}: PlacesAutocompleteInputProps) {
  const placesLib = useMapsLibrary('places');
  const sessionTokenRef = useRef<google.maps.places.AutocompleteSessionToken | null>(null);
  const justSelectedRef = useRef(false);
  const userEditedRef = useRef(false);
  const containerRef = useRef<HTMLDivElement | null>(null);

  const [suggestions, setSuggestions] = useState<google.maps.places.AutocompleteSuggestion[]>([]);
  const [open, setOpen] = useState(false);

  const resetSession = useCallback(() => {
    sessionTokenRef.current = null;
    userEditedRef.current = false;
    setSuggestions([]);
    setOpen(false);
  }, []);

  useEffect(() => {
    const handleOutside = (ev: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(ev.target as Node)) {
        userEditedRef.current = false;
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', handleOutside);
    return () => document.removeEventListener('mousedown', handleOutside);
  }, []);

  useEffect(() => {
    if (!placesLib) return;
    const trimmed = value.trim();
    if (justSelectedRef.current) {
      justSelectedRef.current = false;
      userEditedRef.current = false;
      return;
    }
    // Never auto-open dropdown on initial mount or programmatic route updates
    if (!userEditedRef.current) {
      return;
    }
    if (trimmed.length < 3 || /^-?\d+(\.\d+)?\s*,\s*-?\d+(\.\d+)?$/.test(trimmed)) {
      setSuggestions([]);
      setOpen(false);
      return;
    }

    let cancelled = false;
    const timer = window.setTimeout(async () => {
      try {
        const { AutocompleteSessionToken, AutocompleteSuggestion } = placesLib;
        if (!sessionTokenRef.current) {
          sessionTokenRef.current = new AutocompleteSessionToken();
        }
        const res = await AutocompleteSuggestion.fetchAutocompleteSuggestions({
          input: trimmed,
          sessionToken: sessionTokenRef.current,
          includedRegionCodes: ['in'],
        });
        if (!cancelled && userEditedRef.current) {
          setSuggestions(res.suggestions.slice(0, 5));
          setOpen(res.suggestions.length > 0);
        }
      } catch (err) {
        if (isQuotaError(err)) {
          window.dispatchEvent(new CustomEvent('gmp-quota-exceeded'));
        }
        if (!cancelled) {
          setSuggestions([]);
          setOpen(false);
        }
      }
    }, 260);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [placesLib, value]);

  const handleSelectSuggestion = async (suggestion: google.maps.places.AutocompleteSuggestion) => {
    if (!suggestion.placePrediction) return;
    const labelText = suggestion.placePrediction.text.text;
    try {
      const place = suggestion.placePrediction.toPlace();
      await place.fetchFields({
        fields: ['displayName', 'formattedAddress', 'location'],
      });
      const loc = place.location;
      const resolvedName = place.displayName || labelText;
      justSelectedRef.current = true;
      onChangeText(resolvedName);
      if (loc) {
        onSelectPlace({
          lat: loc.lat(),
          lng: loc.lng(),
          name: resolvedName,
        });
      }
      resetSession();
    } catch (err) {
      if (isQuotaError(err)) {
        window.dispatchEvent(new CustomEvent('gmp-quota-exceeded'));
      }
      justSelectedRef.current = true;
      onChangeText(labelText);
      resetSession();
    }
  };

  return (
    <div ref={containerRef} className="relative">
      <input
        id={id}
        type="text"
        value={value}
        onChange={(e) => {
          userEditedRef.current = true;
          onChangeText(e.target.value);
        }}
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            userEditedRef.current = false;
            setOpen(false);
          }
        }}
        onFocus={() => {
          if (userEditedRef.current && suggestions.length > 0) setOpen(true);
        }}
        placeholder={placeholder}
        className={className}
        autoComplete="off"
      />

      {open && suggestions.length > 0 && (
        <ul
          role="listbox"
          aria-label="Place suggestions"
          className="absolute left-0 right-0 top-full mt-1 z-30 bg-white border border-slate-200 rounded-lg shadow-lg overflow-hidden divide-y divide-slate-100 text-xs"
        >
          {suggestions.map((s, idx) => (
            <li key={s.placePrediction?.placeId ?? idx}>
              <button
                type="button"
                onClick={() => void handleSelectSuggestion(s)}
                className="w-full text-left px-3 py-2 hover:bg-blue-50 text-slate-800 cursor-pointer"
              >
                {s.placePrediction?.text.text}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export function PlacesAutocompleteInput(props: PlacesAutocompleteInputProps) {
  const { ready, hasKey } = useMapsAvailability();
  if (!ready || !hasKey) {
    return (
      <input
        id={props.id}
        type="text"
        value={props.value}
        onChange={(e) => props.onChangeText(e.target.value)}
        placeholder={props.placeholder}
        className={props.className}
      />
    );
  }

  return <PlacesSuggestionsInputInner {...props} />;
}
