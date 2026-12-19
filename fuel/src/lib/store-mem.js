// The same store as store-d1.js, kept in memory. Used by the demo that runs inside a web page (no server),
// and checked against the database version by the tests so both behave the same.
const copy = (o) => (o == null ? o : JSON.parse(JSON.stringify(o)));

export function memStore() {
  const T = { accounts: new Map(), stations: new Map(), docs: new Map(), photos: new Map(), reports: new Map(), drivers: new Map(), trips: new Map(), ai: new Map(), leads: [] };
  const find = (map, fn) => { for (const v of map.values()) if (fn(v)) return copy(v); return null; };
  const list = (map, fn, sort) => { const out = [...map.values()].filter(fn).map(copy); return sort ? out.sort(sort) : out; };
  const patch = (map, id, f) => { const r = map.get(id); if (r) Object.assign(r, copy(f)); };
  return {
    _tables: T,
    accountByKey: async (h) => find(T.accounts, (a) => a.key_hash === h),
    account: async (id) => copy(T.accounts.get(id) || null),
    accounts: async () => list(T.accounts, () => true, (a, b) => b.created_at - a.created_at).map((a) => ({ ...a,
      station_count: [...T.stations.values()].filter((s) => s.account_id === a.id).length,
      delivery_count: [...T.docs.values()].filter((d) => d.account_id === a.id && d.kind === 'delivery').length })),
    addAccount: async (a) => { T.accounts.set(a.id, copy({ owner_name: '', status: 'active', settings: {}, fleet_on: 0, setup_done: 0, is_demo: 0, ...a, fleet_on: a.fleet_on ? 1 : 0, setup_done: a.setup_done ? 1 : 0, is_demo: a.is_demo ? 1 : 0 })); },
    updateAccount: async (id, f) => patch(T.accounts, id, Object.fromEntries(Object.entries(f).map(([k, v]) => [k, typeof v === 'boolean' ? (v ? 1 : 0) : v]))),

    stationByKey: async (h) => find(T.stations, (s) => s.key_hash === h),
    stationByAtgKey: async (h) => find(T.stations, (s) => s.atg_key_hash === h),
    station: async (id) => copy(T.stations.get(id) || null),
    stations: async (accountId) => list(T.stations, (s) => s.account_id === accountId, (a, b) => a.created_at - b.created_at),
    stationsSuppliedBy: async (fcId) => list(T.stations, (s) => s.fuel_company_id === fcId, (a, b) => a.name.localeCompare(b.name)),
    addStation: async (s) => { T.stations.set(s.id, copy({ address: '', supplier: {}, fuel_company_id: null, lat: null, lng: null, atg_key_hash: null, status: 'active', setup_done: 0, ...s, setup_done: s.setup_done ? 1 : 0 })); },
    updateStation: async (id, f) => patch(T.stations, id, Object.fromEntries(Object.entries(f).map(([k, v]) => [k, typeof v === 'boolean' ? (v ? 1 : 0) : v]))),

    doc: async (id) => copy(T.docs.get(id) || null),
    putDoc: async (d) => { const old = T.docs.get(d.id); T.docs.set(d.id, copy({ ...(old || {}), ...d, account_id: old?.account_id || d.account_id, station_id: old?.station_id || d.station_id, kind: old?.kind || d.kind, deleted: !!d.deleted })); },
    stationDocs: async (stationId, since = 0) => list(T.docs, (d) => d.station_id === stationId && d.updated_at > since, (a, b) => a.updated_at - b.updated_at),
    accountDocs: async (accountId, kinds, fromAt) => list(T.docs, (d) => d.account_id === accountId && !d.deleted && kinds.includes(d.kind) && (d.kind === 'tank' || d.at >= fromAt), (a, b) => a.at - b.at),
    ordersForSupplier: async (fcId, fromAt) => {
      const ids = new Set([...T.stations.values()].filter((s) => s.fuel_company_id === fcId).map((s) => s.id));
      return list(T.docs, (d) => ids.has(d.station_id) && d.kind === 'order' && !d.deleted && d.at >= fromAt, (a, b) => b.at - a.at);
    },

    putPhoto: async (p) => { if (!T.photos.has(p.id)) T.photos.set(p.id, copy(p)); },
    photo: async (id) => copy(T.photos.get(id) || null),

    reportFor: async (deliveryId) => find(T.reports, (r) => r.delivery_id === deliveryId),
    report: async (token) => copy(T.reports.get(token) || null),
    addReport: async (r) => { if (![...T.reports.values()].some((x) => x.delivery_id === r.delivery_id)) T.reports.set(r.token, copy(r)); },

    addDriver: async (d) => { T.drivers.set(d.id, copy({ truck: '', status: 'active', ...d })); },
    driverByKey: async (h) => find(T.drivers, (d) => d.key_hash === h),
    drivers: async (accountId) => list(T.drivers, (d) => d.account_id === accountId, (a, b) => a.name.localeCompare(b.name)).map(({ key_hash, ...d }) => d),
    updateDriver: async (id, f) => patch(T.drivers, id, f),
    addTrip: async (t) => { T.trips.set(t.id, copy({ station_id: null, order_id: null, lat: null, lng: null, loc_at: null, data: {}, ...t })); },
    trip: async (id) => copy(T.trips.get(id) || null),
    updateTrip: async (id, f) => patch(T.trips, id, f),
    accountTrips: async (accountId, fromAt) => list(T.trips, (t) => t.account_id === accountId && t.updated_at >= fromAt, (a, b) => b.updated_at - a.updated_at),
    driverTrips: async (driverId, fromAt) => list(T.trips, (t) => t.driver_id === driverId && (!['done', 'cancelled'].includes(t.status) || t.updated_at >= fromAt), (a, b) => b.created_at - a.created_at),
    stationTrips: async (stationId) => list(T.trips, (t) => t.station_id === stationId && ['loading', 'on_way', 'arrived'].includes(t.status), (a, b) => b.created_at - a.created_at),

    bumpAi: async (stationId, hour) => { const k = stationId + ':' + hour; T.ai.set(k, (T.ai.get(k) || 0) + 1); return T.ai.get(k); },
    addLead: async (l) => { T.leads.push(copy({ id: T.leads.length + 1, ...l })); },
    leadsFromIp: async (ipHash, since) => T.leads.filter((l) => l.ip_hash === ipHash && l.created_at > since).length,
    leads: async () => T.leads.map(({ ip_hash, ...l }) => copy(l)).reverse(),
  };
}
