import { findCountry, geometryBounds, geometryContains, nearestPlace, validateCoordinates } from './geometry.js';
import { LocalCache } from './cache.js';

const VERSION = '1.0.0';

export class JoyfulnestGeoResolver {
  constructor({ baseUrl = new URL('../datasets/v1.0.0/', import.meta.url), persistentCache = true, fetchImpl = globalThis.fetch } = {}) {
    this.baseUrl = baseUrl instanceof URL ? baseUrl : new URL(baseUrl, globalThis.location?.href ?? import.meta.url);
    this.fetchImpl = fetchImpl;
    this.cache = new LocalCache({ persistent: persistentCache });
    this.countriesPromise = null;
    this.placePromises = new Map();
    this.myanmarAdminPromise = null;
    this.bytesDownloaded = 0;
  }

  async fetchJson(path) {
    const url = new URL(path, this.baseUrl);
    const response = await this.fetchImpl(url);
    if (!response.ok) throw new Error(`Dataset request failed (${response.status}): ${path}`);
    const data = await response.json();
    const sizeHeader = Number(response.headers?.get?.('content-length'));
    this.bytesDownloaded += Number.isFinite(sizeHeader) ? sizeHeader : new TextEncoder().encode(JSON.stringify(data)).length;
    return data;
  }

  async getCountries() {
    if (!this.countriesPromise) this.countriesPromise = this.fetchJson('countries-50m-plus-small-10m.json').then((file) => file.countries);
    return this.countriesPromise;
  }

  async getPlaces(countryCode) {
    if (!this.placePromises.has(countryCode)) {
      const pending = this.fetchJson(`places/${countryCode}.json`).then((file) => file.places).catch((error) => {
        if (/404/.test(error.message)) return null;
        throw error;
      });
      this.placePromises.set(countryCode, pending);
    }
    return this.placePromises.get(countryCode);
  }

  async getMyanmarAdmin() {
    if (!this.myanmarAdminPromise) {
      const load = (path) => this.fetchJson(path).catch(() => null);
      this.myanmarAdminPromise = Promise.all([
        load('myanmar/adm1.json'), load('myanmar/adm2.json'), load('myanmar/adm3.json'),
      ]).then(([adm1, adm2, adm3]) => {
        const prepare = (features) => features.map((feature) => ({ ...feature, bbox: geometryBounds(feature.geometry) }));
        if (!adm1 && !adm2 && !adm3) return null;
        return { adm1: prepare(adm1?.features ?? []), adm2: prepare(adm2?.features ?? []), adm3: prepare(adm3?.features ?? []) };
      });
    }
    return this.myanmarAdminPromise;
  }

  async resolve({ latitude, longitude, language = 'en' } = {}) {
    if (!validateCoordinates(latitude, longitude)) return this.resultBase(latitude, longitude, 'invalid_coordinates');
    const countries = await this.getCountries().catch(() => null);
    if (!countries) return this.resultBase(latitude, longitude, 'dataset_unavailable');
    const country = findCountry(latitude, longitude, countries);
    if (!country) return this.resultBase(latitude, longitude, 'unresolved');

    const key = this.cache.key(latitude, longitude, VERSION);
    const cached = await this.cache.get(key);
    if (cached.value) return { ...cached.value, cache: cached.hit };

    let result = this.resultBase(latitude, longitude, 'approximate');
    result.countryCode = country.code;
    result.country = { en: country.name || null, my: country.nameLocal || null };
    result.displayName = { en: country.name || null, my: country.nameLocal || country.name || null };
    result.languageUsed = language === 'my' && country.nameLocal ? 'my' : 'en';
    result.resolutionLevel = 'country';
    result.confidence = 'low';
    result.sourceDataset = 'Natural Earth 1:50m';

    if (country.code === 'MM') {
      const admin = await this.getMyanmarAdmin();
      if (admin) {
        const point = [longitude, latitude];
        const match = (features) => features
          .filter(({ bbox }) => bbox && longitude >= bbox[0] && longitude <= bbox[2] && latitude >= bbox[1] && latitude <= bbox[3])
          .filter(({ geometry }) => geometryContains(point, geometry))
          .sort((a, b) => (a.bbox[2] - a.bbox[0]) * (a.bbox[3] - a.bbox[1]) - (b.bbox[2] - b.bbox[0]) * (b.bbox[3] - b.bbox[1]))[0];
        const region = match(admin.adm1);
        const district = match(admin.adm2);
        const township = match(admin.adm3);
        if (region) result.region = { en: region.name, my: null };
        if (district) result.district = { en: district.name, my: null };
        if (township) result.township = { en: township.name, my: null };
        if (township || district || region) {
          result.resolutionLevel = township ? 'township' : district ? 'district' : 'region';
          result.confidence = 'medium';
          result.status = township || district ? 'resolved' : 'approximate';
          result.sourceDataset = 'Natural Earth + geoBoundaries Myanmar ADM1/ADM2/ADM3';
          result.administrativeSource = 'geoBoundaries gbOpen';
          result.boundaryYear = '2019';
          result.contextNote = 'Administrative polygon match. Locality, when shown, is still only a nearby populated-place suggestion.';
        }
      }
    }

    const hasAdminPolygon = result.administrativeSource === 'geoBoundaries gbOpen';
    const resolvedAdminPolygon = hasAdminPolygon && ['district', 'township'].includes(result.resolutionLevel);
    const places = await this.getPlaces(country.code).catch(() => null);
    if (places === null) {
      const hasAdminMatch = Boolean(result.region || result.district || result.township);
      if (!hasAdminMatch) result.status = 'dataset_unavailable';
      result.cache = 'miss';
      if (hasAdminMatch) await this.cache.set(key, result);
      return result;
    }
    if (places.length) {
      const closest = nearestPlace(latitude, longitude, places);
      if (closest && closest.distanceMeters <= 75000) {
        const { place } = closest;
        const placeName = place.name || null;
        result.locality = { en: placeName, my: null };
        if (!hasAdminPolygon) {
          if (!result.region && place.region) result.region = { en: place.region, my: null };
          if (!result.district && place.district) result.district = { en: place.district, my: null };
        } else if (place.region || place.district) {
          result.nearestPlaceAdminContext = { region: place.region || null, district: place.district || null, note: 'GeoNames codes belong to the nearest populated-place point and are not polygon-validated for this coordinate.' };
        }
        result.displayName.en = [placeName, country.name].filter(Boolean).join(', ');
        result.displayName.my = result.displayName.en;
        result.languageUsed = 'en';
        result.nearestPlace = placeName;
        result.nearestPlacePopulation = place.population;
        result.distanceMeters = Math.round(closest.distanceMeters);
        result.localityAccuracy = 'nearest_place_approximate';
        if (resolvedAdminPolygon) {
          result.status = 'resolved';
          result.sourceDataset += ' + GeoNames cities15000';
        } else if (hasAdminPolygon) {
          result.status = 'approximate';
          result.confidence = 'medium';
          result.contextNote = 'A Myanmar region polygon matched. Locality and any nearest-place administrative context are approximate; no district/township polygon matched this coordinate.';
          result.sourceDataset += ' + GeoNames cities15000';
        } else {
          result.resolutionLevel = 'nearest_populated_place';
          result.confidence = closest.distanceMeters <= 5000 ? 'medium' : 'low';
          result.status = 'approximate';
          result.contextNote = 'Nearest GeoNames populated-place point; administrative units were not polygon-validated.';
          result.sourceDataset = 'Natural Earth + GeoNames cities15000';
        }
      }
    }
    result.cache = 'miss';
    await this.cache.set(key, result);
    return result;
  }

  resultBase(latitude, longitude, status) {
    return { latitude, longitude, countryCode: null, country: null, region: null, district: null, township: null, locality: null, displayName: { en: null, my: null }, confidence: 'none', resolutionLevel: null, distanceMeters: null, source: 'joyfulnest-geo', datasetVersion: VERSION, status, languageUsed: 'en', cache: 'miss' };
  }

  async resolveBatch(locations, { concurrency = 8, onProgress, signal } = {}) {
    const output = new Array(locations.length);
    const unique = new Map();
    locations.forEach((coord, index) => {
      const lat = Number(coord?.latitude), lon = Number(coord?.longitude);
      const key = validateCoordinates(lat, lon) ? `${lat.toFixed(5)}:${lon.toFixed(5)}` : `invalid:${index}`;
      if (!unique.has(key)) unique.set(key, { coord: { ...coord, latitude: lat, longitude: lon }, indices: [] });
      unique.get(key).indices.push(index);
    });
    const work = [...unique.values()];
    let cursor = 0, completed = 0;
    const worker = async () => {
      while (true) {
        if (signal?.aborted) return;
        const i = cursor++;
        if (i >= work.length) return;
        const item = work[i];
        let value;
        try { value = await this.resolve(item.coord); }
        catch (error) { value = { ...this.resultBase(item.coord.latitude, item.coord.longitude, 'dataset_unavailable'), error: error.message }; }
        for (const index of item.indices) output[index] = value;
        completed += item.indices.length;
        onProgress?.({ completed, total: locations.length, uniqueCompleted: i + 1, uniqueTotal: work.length });
      }
    };
    await Promise.all(Array.from({ length: Math.max(1, Math.min(32, concurrency | 0)) }, worker));
    if (signal?.aborted) throw new DOMException('Batch cancelled', 'AbortError');
    return output;
  }
}

export const JoyfulnestGeo = new JoyfulnestGeoResolver();
export { VERSION as DATASET_VERSION };
