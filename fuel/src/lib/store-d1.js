// Where everything is kept: Cloudflare D1 (SQLite). Every SQL statement in the app lives in this file.
// src/lib/store-mem.js does the same job in memory, for the demo that runs inside a web page.
const J = (s, d = {}) => { try { return s ? JSON.parse(s) : d; } catch { return d; } };
const acct = (r) => r && { ...r, settings: J(r.settings) };
const stn = (r) => r && { ...r, supplier: J(r.supplier) };
const doc = (r) => r && { ...r, data: J(r.data), deleted: !!r.deleted };
const trip = (r) => r && { ...r, data: J(r.data) };
const all = async (st) => (await st.all()).results;

function sets(fields, jsonCols = []) {
  const keys = Object.keys(fields);
  return { sql: keys.map((k) => `${k} = ?`).join(', '), args: keys.map((k) => (jsonCols.includes(k) ? JSON.stringify(fields[k]) : typeof fields[k] === 'boolean' ? (fields[k] ? 1 : 0) : fields[k])) };
}

export function d1Store(DB) {
  const q = (sql, ...args) => DB.prepare(sql).bind(...args);
  return {
    // accounts
    accountByKey: async (h) => acct(await q('SELECT * FROM accounts WHERE key_hash = ?', h).first()),
    account: async (id) => acct(await q('SELECT * FROM accounts WHERE id = ?', id).first()),
    accounts: async () => (await all(q(`SELECT a.*, (SELECT COUNT(*) FROM stations s WHERE s.account_id = a.id) AS station_count,
        (SELECT COUNT(*) FROM docs d WHERE d.account_id = a.id AND d.kind = 'delivery') AS delivery_count FROM accounts a ORDER BY a.created_at DESC`))).map(acct),
    addAccount: (a) => q('INSERT INTO accounts (id, kind, name, owner_name, status, key_hash, settings, fleet_on, setup_done, is_demo, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      a.id, a.kind, a.name, a.owner_name || '', a.status || 'active', a.key_hash, JSON.stringify(a.settings || {}), a.fleet_on ? 1 : 0, a.setup_done ? 1 : 0, a.is_demo ? 1 : 0, a.created_at).run(),
    updateAccount: (id, f) => { const s = sets(f, ['settings']); return q(`UPDATE accounts SET ${s.sql} WHERE id = ?`, ...s.args, id).run(); },

    // stations
    stationByKey: async (h) => stn(await q('SELECT * FROM stations WHERE key_hash = ?', h).first()),
    stationByAtgKey: async (h) => stn(await q('SELECT * FROM stations WHERE atg_key_hash = ?', h).first()),
    station: async (id) => stn(await q('SELECT * FROM stations WHERE id = ?', id).first()),
    stations: async (accountId) => (await all(q('SELECT * FROM stations WHERE account_id = ? ORDER BY created_at', accountId))).map(stn),
    stationsSuppliedBy: async (fcId) => (await all(q('SELECT * FROM stations WHERE fuel_company_id = ? ORDER BY name', fcId))).map(stn),
    addStation: (s) => q('INSERT INTO stations (id, account_id, name, address, key_hash, supplier, fuel_company_id, lat, lng, status, setup_done, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      s.id, s.account_id, s.name, s.address || '', s.key_hash, JSON.stringify(s.supplier || {}), s.fuel_company_id || null, s.lat ?? null, s.lng ?? null, s.status || 'active', s.setup_done ? 1 : 0, s.created_at).run(),
    updateStation: (id, f) => { const s = sets(f, ['supplier']); return q(`UPDATE stations SET ${s.sql} WHERE id = ?`, ...s.args, id).run(); },

    // documents (tanks, readings, orders, deliveries, alerts)
    doc: async (id) => doc(await q('SELECT * FROM docs WHERE id = ?', id).first()),
    putDoc: (d) => q(`INSERT INTO docs (id, account_id, station_id, kind, data, at, updated_at, deleted) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET data = excluded.data, at = excluded.at, updated_at = excluded.updated_at, deleted = excluded.deleted`,
      d.id, d.account_id, d.station_id, d.kind, JSON.stringify(d.data), d.at, d.updated_at, d.deleted ? 1 : 0).run(),
    stationDocs: async (stationId, since = 0) => (await all(q('SELECT * FROM docs WHERE station_id = ? AND updated_at > ? ORDER BY updated_at', stationId, since))).map(doc),
    accountDocs: async (accountId, kinds, fromAt) => (await all(q(`SELECT * FROM docs WHERE account_id = ? AND deleted = 0 AND kind IN (${kinds.map(() => '?').join(',')}) AND (kind = 'tank' OR at >= ?) ORDER BY at`, accountId, ...kinds, fromAt))).map(doc),
    ordersForSupplier: async (fcId, fromAt) => (await all(q(`SELECT d.* FROM docs d JOIN stations s ON s.id = d.station_id WHERE s.fuel_company_id = ? AND d.kind = 'order' AND d.deleted = 0 AND d.at >= ? ORDER BY d.at DESC`, fcId, fromAt))).map(doc),

    // photos
    putPhoto: (p) => q('INSERT OR IGNORE INTO photos (id, station_id, account_id, data, created_at) VALUES (?, ?, ?, ?, ?)', p.id, p.station_id, p.account_id, p.data, p.created_at).run(),
    photo: (id) => q('SELECT * FROM photos WHERE id = ?', id).first(),

    // shareable reports
    reportFor: (deliveryId) => q('SELECT * FROM reports WHERE delivery_id = ?', deliveryId).first(),
    report: (token) => q('SELECT * FROM reports WHERE token = ?', token).first(),
    addReport: (r) => q('INSERT OR IGNORE INTO reports (token, delivery_id, station_id, account_id, created_at) VALUES (?, ?, ?, ?, ?)', r.token, r.delivery_id, r.station_id, r.account_id, r.created_at).run(),

    // fuel company side
    addDriver: (d) => q('INSERT INTO drivers (id, account_id, name, truck, key_hash, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)', d.id, d.account_id, d.name, d.truck || '', d.key_hash, d.status || 'active', d.created_at).run(),
    driverByKey: (h) => q('SELECT * FROM drivers WHERE key_hash = ?', h).first(),
    drivers: async (accountId) => all(q('SELECT id, account_id, name, truck, status, created_at FROM drivers WHERE account_id = ? ORDER BY name', accountId)),
    updateDriver: (id, f) => { const s = sets(f); return q(`UPDATE drivers SET ${s.sql} WHERE id = ?`, ...s.args, id).run(); },
    addTrip: (t) => q('INSERT INTO trips (id, account_id, driver_id, station_id, order_id, status, data, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)', t.id, t.account_id, t.driver_id, t.station_id || null, t.order_id || null, t.status, JSON.stringify(t.data || {}), t.created_at, t.updated_at).run(),
    trip: async (id) => trip(await q('SELECT * FROM trips WHERE id = ?', id).first()),
    updateTrip: (id, f) => { const s = sets(f, ['data']); return q(`UPDATE trips SET ${s.sql} WHERE id = ?`, ...s.args, id).run(); },
    accountTrips: async (accountId, fromAt) => (await all(q('SELECT * FROM trips WHERE account_id = ? AND updated_at >= ? ORDER BY updated_at DESC', accountId, fromAt))).map(trip),
    driverTrips: async (driverId, fromAt) => (await all(q("SELECT * FROM trips WHERE driver_id = ? AND (status NOT IN ('done', 'cancelled') OR updated_at >= ?) ORDER BY created_at DESC", driverId, fromAt))).map(trip),
    stationTrips: async (stationId) => (await all(q("SELECT * FROM trips WHERE station_id = ? AND status IN ('loading', 'on_way', 'arrived') ORDER BY created_at DESC", stationId))).map(trip),

    // limits and leads
    bumpAi: async (stationId, hour) => {
      await q('INSERT INTO ai_use (station_id, hour, n) VALUES (?, ?, 1) ON CONFLICT(station_id, hour) DO UPDATE SET n = n + 1', stationId, hour).run();
      return (await q('SELECT n FROM ai_use WHERE station_id = ? AND hour = ?', stationId, hour).first()).n;
    },
    addLead: (l) => q('INSERT INTO leads (name, business, role, email, phone, stations, gauge, message, ip_hash, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)', l.name, l.business, l.role, l.email, l.phone, l.stations, l.gauge, l.message, l.ip_hash, l.created_at).run(),
    leadsFromIp: async (ipHash, since) => (await q('SELECT COUNT(*) AS n FROM leads WHERE ip_hash = ? AND created_at > ?', ipHash, since).first()).n,
    leads: async () => all(q('SELECT id, name, business, role, email, phone, stations, gauge, message, created_at FROM leads ORDER BY created_at DESC LIMIT 500')),
  };
}
