import { parseGoogleGeocodeResult } from './addressUtils';

export interface CurrentLocationAddress {
  latitude: number;
  longitude: number;
  /** Full readable address ('' when it could not be looked up — coordinates are still valid). */
  address: string;
  city: string;
  state: string;
  pincode: string;
}

/** Google Plus Codes like "33MC+R76, " at the start of an address are noise for people. */
const stripPlusCode = (s: string) => s.replace(/^[A-Z0-9]{4}\+[A-Z0-9]{2,3},?\s*/i, '').trim();

function requestPosition(options: PositionOptions): Promise<{ latitude: number; longitude: number }> {
  return new Promise((resolve, reject) => {
    navigator.geolocation.getCurrentPosition(
      (p) => resolve({
        latitude: Number(p.coords.latitude.toFixed(6)),
        longitude: Number(p.coords.longitude.toFixed(6)),
      }),
      (err) => reject(err),
      options
    );
  });
}

async function getGpsPosition(): Promise<{ latitude: number; longitude: number }> {
  if (typeof navigator === 'undefined' || !navigator.geolocation) {
    throw new Error('Location is not supported on this device. Please type the address.');
  }

  try {
    return await requestPosition({ enableHighAccuracy: true, timeout: 10000, maximumAge: 10000 });
  } catch (err: any) {
    if (err?.code === 1) {
      throw new Error('Location permission denied. Allow location for this app in phone settings, then try again.');
    }
    // Desktop / indoor devices without GPS hardware often fail high-accuracy requests (code 2/3);
    // retry with network/Wi-Fi positioning and a short cache window.
    try {
      return await requestPosition({ enableHighAccuracy: false, timeout: 10000, maximumAge: 60000 });
    } catch (fallbackErr: any) {
      throw new Error(
        fallbackErr?.code === 1
          ? 'Location permission denied. Allow location for this app in phone settings, then try again.'
          : 'Could not get your current location. Turn on GPS and try again.'
      );
    }
  }
}

async function reverseGeocode(latitude: number, longitude: number): Promise<Omit<CurrentLocationAddress, 'latitude' | 'longitude'>> {
  const apiKey = import.meta.env.VITE_GOOGLE_MAPS_API_KEY;
  if (apiKey) {
    try {
      const res = await fetch(`https://maps.googleapis.com/maps/api/geocode/json?latlng=${latitude},${longitude}&key=${apiKey}`);
      const data = await res.json();
      if (data.status === 'OK' && data.results?.length) {
        const parsed = parseGoogleGeocodeResult(data.results[0]);
        return {
          address: stripPlusCode(parsed.formattedAddress || data.results[0].formatted_address || ''),
          city: parsed.city,
          state: parsed.state,
          pincode: parsed.pincode,
        };
      }
    } catch {
      /* fall through to OpenStreetMap */
    }
  }
  try {
    const res = await fetch(
      `https://nominatim.openstreetmap.org/reverse?format=json&lat=${latitude}&lon=${longitude}&zoom=18&addressdetails=1&accept-language=en`
    );
    if (res.ok) {
      const d = await res.json();
      const a = d.address || {};
      return {
        address: d.display_name || '',
        city: a.city || a.town || a.village || a.state_district || a.county || '',
        state: a.state || '',
        pincode: a.postcode ? String(a.postcode).replace(/\D/g, '').slice(0, 6) : '',
      };
    }
  } catch {
    /* address lookup failed; coordinates are still returned */
  }
  return { address: '', city: '', state: '', pincode: '' };
}

/**
 * Reverse-geocodes known coordinates into a readable address without calling browser geolocation again.
 */
export async function reverseGeocodeCoordinates(
  latitude: number,
  longitude: number
): Promise<CurrentLocationAddress> {
  const lat = Number(latitude.toFixed(6));
  const lng = Number(longitude.toFixed(6));
  const resolved = await reverseGeocode(lat, lng);
  return { latitude: lat, longitude: lng, ...resolved };
}

/**
 * GPS position of this device plus its readable address.
 * Rejects only when the position itself is unavailable (permission denied / GPS off).
 */
export async function getCurrentLocationAddress(): Promise<CurrentLocationAddress> {
  const { latitude, longitude } = await getGpsPosition();
  return reverseGeocodeCoordinates(latitude, longitude);
}
