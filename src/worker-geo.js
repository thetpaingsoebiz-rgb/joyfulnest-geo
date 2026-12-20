import { JoyfulnestGeoResolver, DATASET_VERSION } from './resolver.js';

const GEO_DATASET_BASE_URL = 'https://divine-brook-b946.thetpaingsoe-biz.workers.dev/';

let sharedResolver = null;

function getResolver() {
  if (!sharedResolver) {
    sharedResolver = new JoyfulnestGeoResolver({
      baseUrl: GEO_DATASET_BASE_URL,
      persistentCache: false,
      fetchImpl: (url) => fetch(url),
    });
  }
  return sharedResolver;
}

function buildDisplayName(result) {
  if (result.township?.en && result.region?.en) {
    return `${result.township.en}, ${result.region.en}`;
  }
  if (result.district?.en && result.region?.en) {
    return `${result.district.en}, ${result.region.en}`;
  }
  if (result.displayName?.en) {
    return result.displayName.en;
  }
  if (result.locality?.en && result.country?.en) {
    return `${result.locality.en}, ${result.country.en}`;
  }
  return result.country?.en || null;
}

/**
 * Resolve (latitude, longitude) using D1 geo_cache first, then Joyfulnest Geo dataset.
 *
 * @param {number} latitude
 * @param {number} longitude
 * @param {D1Database} db - Central D1 database binding (e.g., env.DB or env.CENTRAL_DB)
 * @param {ExecutionContext} [ctx] - Optional Worker ctx for non-blocking cache writes
 */
export async function resolveGeoLocation(latitude, longitude, db, ctx) {
  const lat = Number(latitude);
  const lng = Number(longitude);

  if (!Number.isFinite(lat) || !Number.isFinite(lng) || lat < -90 || lat > 90 || lng < -180 || lng > 180) {
    return null;
  }

  // Round to 2 decimal places (~1.1 km precision) to maximize cache hits & protect privacy
  const latRounded = lat.toFixed(2);
  const lngRounded = lng.toFixed(2);
  const coordKey = `${latRounded},${lngRounded}`;

  // 1) Check Central D1 geo_cache first (PRIMARY KEY lookup = 1 row read)
  if (db) {
    try {
      const cached = await db
        .prepare(
          'SELECT coord_key, country_code, city, region, country, display_name, dataset_version FROM geo_cache WHERE coord_key = ?'
        )
        .bind(coordKey)
        .first();

      if (cached && cached.display_name) {
        return {
          coordKey: cached.coord_key,
          countryCode: cached.country_code,
          city: cached.city,
          region: cached.region,
          country: cached.country,
          displayName: cached.display_name,
          datasetVersion: cached.dataset_version,
          source: 'd1_cache',
        };
      }
    } catch (err) {
      console.error('geo_cache read failed:', err);
    }
  }

  // 2) Resolve via joyfulnest-geo static dataset on Cloudflare
  const resolver = getResolver();
  const result = await resolver.resolve({
    latitude: Number(latRounded),
    longitude: Number(lngRounded),
    language: 'en',
  });

  if (!result || result.status === 'invalid_coordinates' || result.status === 'dataset_unavailable') {
    return null;
  }

  const displayName = buildDisplayName(result);
  if (!displayName) {
    return null;
  }

  const payload = {
    coordKey,
    countryCode: result.countryCode || null,
    city: result.township?.en || result.locality?.en || result.district?.en || null,
    region: result.region?.en || null,
    country: result.country?.en || null,
    displayName,
    datasetVersion: result.datasetVersion || DATASET_VERSION,
    source: 'joyfulnest_geo',
  };

  // 3) Save to Central D1 geo_cache (non-blocking if ctx is provided)
  if (db) {
    const savePromise = db
      .prepare(
        `INSERT OR IGNORE INTO geo_cache
          (coord_key, country_code, city, region, country, display_name, dataset_version, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .bind(
        payload.coordKey,
        payload.countryCode,
        payload.city,
        payload.region,
        payload.country,
        payload.displayName,
        payload.datasetVersion,
        Date.now()
      )
      .run()
      .catch((err) => {
        console.error('geo_cache write failed:', err);
      });

    if (ctx && typeof ctx.waitUntil === 'function') {
      ctx.waitUntil(savePromise);
    } else {
      await savePromise;
    }
  }

  return payload;
}
