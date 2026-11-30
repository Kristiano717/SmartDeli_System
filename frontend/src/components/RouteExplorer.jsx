import { useEffect, useMemo, useState } from 'react';
import { MapContainer, TileLayer, Polyline, CircleMarker, Tooltip, useMap, useMapEvents } from 'react-leaflet';
import 'leaflet/dist/leaflet.css';
import './RouteExplorer.css';

const API_URL = window.location.port === '5173' ? 'http://localhost:8000' : '';

// The cached road graph covers roughly a 4 km radius around central Pune, so these
// corridors stay inside it (each endpoint is within ~100 m of a road node).
// Kept in sync with the Algorithm Race presets.
const CORRIDORS = [
  { id: 'fc_koregaon', name: 'FC Road → Koregaon Park', from: { lat: 18.5246, lng: 73.8413 }, to: { lat: 18.5362, lng: 73.8890 } },
  { id: 'deccan_station', name: 'Deccan → Pune Junction', from: { lat: 18.5167, lng: 73.8406 }, to: { lat: 18.5289, lng: 73.8744 } },
  { id: 'swargate_shivajinagar', name: 'Swargate → Shivajinagar', from: { lat: 18.5018, lng: 73.8636 }, to: { lat: 18.5314, lng: 73.8446 } },
  { id: 'modelcolony_camp', name: 'Model Colony → Camp', from: { lat: 18.5308, lng: 73.8290 }, to: { lat: 18.5158, lng: 73.8786 } },
];

// Above this distance a requested point is treated as off the road network.
const OFF_NETWORK_M = 150;

const ALGOS = [
  { key: 'dijkstra', name: "Dijkstra", color: '#0a84ff', kind: 'Weighted · optimal', complexity: 'O((V + E) log V)',
    note: 'Expands the cheapest frontier node first in every direction. Always finds the shortest weighted path.' },
  { key: 'astar', name: 'A*', color: '#34c759', kind: 'Heuristic · optimal', complexity: 'O(E + V log V)',
    note: 'Dijkstra plus a straight-line-distance estimate to the goal, so the search leans toward the destination.' },
  { key: 'bellman_ford', name: 'Bellman–Ford', color: '#ff9f0a', kind: 'Edge relaxation · optimal', complexity: 'O(V · E)',
    note: 'Relaxes every edge repeatedly. Same answer as Dijkstra here, but handles negative weights and is much slower.' },
  { key: 'bfs', name: 'BFS', color: '#bf5af2', kind: 'Unweighted · fewest hops', complexity: 'O(V + E)',
    note: 'Explores level by level. Finds the route with the fewest road segments, not the shortest distance.' },
  { key: 'dfs', name: 'DFS', color: '#ff375f', kind: 'Unweighted · not optimal', complexity: 'O(V + E)',
    note: 'Goes deep down one branch before backtracking. Finds a route, often a long wandering one.' },
  { key: 'greedy', name: 'Greedy best-first', color: '#64d2ff', kind: 'Heuristic only · not optimal', complexity: 'O(b^m)',
    note: 'Always moves to whichever node looks closest to the goal. Fast, but can be fooled into detours.' },
  { key: 'floyd_warshall', name: 'Floyd–Warshall', color: '#ffd60a', kind: 'All-pairs · corridor subgraph', complexity: 'O(V³)',
    note: 'Computes shortest paths between every pair of nodes, then reads off this trip. O(V³) is far too slow for the whole map, so it runs on a band of up to 1,200 nodes along the straight line between the endpoints: optimal inside that band, sometimes a little longer than Dijkstra overall.' },
];

const fmtKm = (m) => (m ? `${(m / 1000).toFixed(2)} km` : '—');
const fmtMin = (s) => (s ? `${(s / 60).toFixed(1)} min` : '—');

function FitBounds({ bounds }) {
  const map = useMap();
  useEffect(() => {
    if (!bounds) return;
    // The container can have no size yet (still laying out, or the page opened in a
    // background tab); fitting then zooms all the way in. Refit whenever it resizes.
    const container = map.getContainer();
    const fit = () => {
      if (!container.clientWidth || !container.clientHeight) return;
      map.invalidateSize();
      map.fitBounds(bounds, { padding: [20, 20] });
    };
    fit();
    const t = setTimeout(fit, 150);
    const observer = new ResizeObserver(fit);
    observer.observe(container);
    return () => { clearTimeout(t); observer.disconnect(); };
  }, [map, bounds]);
  return null;
}

function ClickPicker({ active, onPick }) {
  useMapEvents({
    click(e) {
      if (active) onPick({ lat: e.latlng.lat, lng: e.latlng.lng });
    },
  });
  return null;
}

// The route starts/ends at the nearest road node. Draw the marker there so it meets the
// route; if the requested point was far from any road, also show where it was asked for.
function Endpoint({ requested, snapped, snapM, color, label, large }) {
  const pos = snapped || [requested.lat, requested.lng];
  const off = snapped && snapM > OFF_NETWORK_M;
  return (
    <>
      {off && (
        <>
          <Polyline positions={[[requested.lat, requested.lng], snapped]} pathOptions={{ color, weight: 2, dashArray: '5 6', opacity: 0.8 }} />
          <CircleMarker center={[requested.lat, requested.lng]} radius={large ? 7 : 5} pathOptions={{ color, weight: 2, fillOpacity: 0, dashArray: '3 3' }}>
            <Tooltip>{label} you picked: outside the road network, {(snapM / 1000).toFixed(2)} km from the nearest road</Tooltip>
          </CircleMarker>
        </>
      )}
      <CircleMarker center={pos} radius={large ? 8 : 6} pathOptions={{ color: '#fff', weight: 2, fillColor: color, fillOpacity: 1 }}>
        <Tooltip>{off ? `${label} (nearest road)` : label}</Tooltip>
      </CircleMarker>
    </>
  );
}

function AlgoMap({ algo, data, from, to, bounds, showExplored, picking, onPick, large }) {
  return (
    <MapContainer
      center={[from.lat, from.lng]}
      zoom={13}
      className={`rx-map ${picking ? 'rx-map-picking' : ''}`}
      preferCanvas
      zoomControl={large}
      attributionControl={large}
    >
      <TileLayer url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png" attribution="&copy; OpenStreetMap" className="dark-osm-tiles" maxZoom={19} />
      <FitBounds bounds={bounds} />
      <ClickPicker active={picking} onPick={onPick} />

      {showExplored && data?.explored_coords?.map((p, i) => (
        <CircleMarker key={i} center={p} radius={large ? 2.5 : 1.6} pathOptions={{ color: algo.color, weight: 0, fillOpacity: 0.28 }} />
      ))}

      {data?.path_coords?.length > 1 && (
        <>
          <Polyline positions={data.path_coords} pathOptions={{ color: '#000', weight: large ? 8 : 6, opacity: 0.45 }} />
          <Polyline positions={data.path_coords} pathOptions={{ color: algo.color, weight: large ? 5 : 3.5, opacity: 1 }} />
        </>
      )}

      <Endpoint requested={from} snapped={data?.source_coords} snapM={data?.source_snap_m} color="#32d74b" label="Start" large={large} />
      {to && (
        <Endpoint requested={to} snapped={data?.target_coords} snapM={data?.target_snap_m} color="#ff453a" label="Destination" large={large} />
      )}
    </MapContainer>
  );
}

function Metrics({ data, best }) {
  if (!data) return <div className="rx-metrics rx-muted">No result yet</div>;
  if (data.error || !data.path_coords?.length) {
    return <div className="rx-metrics rx-error">No route found{data.error ? `: ${data.error}` : ''}</div>;
  }
  const over = best?.distance_m ? ((data.distance_m - best.distance_m) / best.distance_m) * 100 : null;
  return (
    <div className="rx-metrics">
      <div><span>Distance</span><b>{fmtKm(data.distance_m)}</b></div>
      <div><span>Est. travel</span><b>{fmtMin(data.estimated_time_s)}</b></div>
      <div><span>Nodes explored</span><b>{data.nodes_explored?.toLocaleString() ?? '—'}</b></div>
      <div><span>Compute</span><b>{data.time_ms != null ? `${data.time_ms.toFixed(1)} ms` : '—'}</b></div>
      <div><span>Road segments</span><b>{data.path_length ?? '—'}</b></div>
      <div>
        <span>vs shortest</span>
        <b className={over == null ? '' : over < 0.5 ? 'rx-good' : over < 15 ? 'rx-warn' : 'rx-bad'}>
          {over == null ? '—' : over < 0.5 ? 'Shortest' : `+${over.toFixed(1)}%`}
        </b>
      </div>
    </div>
  );
}

export default function RouteExplorer({ onBack }) {
  const [corridorId, setCorridorId] = useState(CORRIDORS[0].id);
  const [from, setFrom] = useState(CORRIDORS[0].from);
  const [to, setTo] = useState(CORRIDORS[0].to);
  const [results, setResults] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const [showExplored, setShowExplored] = useState(true);
  const [picking, setPicking] = useState(null); // null | 'from' | 'to'
  const [focused, setFocused] = useState(null);

  const run = async (a = from, b = to) => {
    if (!a || !b) return;
    setLoading(true);
    setError(null);
    const url = `${API_URL}/api/algorithms/compare?from_lat=${a.lat}&from_lng=${a.lng}&to_lat=${b.lat}&to_lng=${b.lng}`;
    try {
      // Retry a few times so opening the page while the backend is still loading the graph works.
      let res;
      for (let attempt = 0; attempt < 4; attempt++) {
        try {
          res = await fetch(url);
          if (res.ok) break;
        } catch (err) {
          if (attempt === 3) throw err;
        }
        await new Promise((r) => setTimeout(r, 2000));
      }
      if (!res?.ok) throw new Error(`HTTP ${res?.status}`);
      setResults(await res.json());
    } catch (e) {
      setError('Could not reach the backend at /api/algorithms/compare. Is it running on port 8000?');
      setResults(null);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { run(); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const onKey = (e) => {
      if (e.key !== 'Escape') return;
      if (picking) setPicking(null);
      else if (focused) setFocused(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [picking, focused]);

  const chooseCorridor = (c) => {
    setCorridorId(c.id);
    setFrom(c.from);
    setTo(c.to);
    setPicking(null);
    run(c.from, c.to);
  };

  const handlePick = (pt) => {
    setCorridorId('custom');
    if (picking === 'from') {
      setFrom(pt);
      setTo(null);
      setResults(null);
      setPicking('to');
    } else {
      setTo(pt);
      setPicking(null);
      run(from, pt);
    }
  };

  // Each map fits its own route, so a wandering DFS path doesn't zoom every other map out.
  const boundsByAlgo = useMemo(() => {
    const out = {};
    ALGOS.forEach((a) => {
      const pts = [[from.lat, from.lng]];
      if (to) pts.push([to.lat, to.lng]);
      (results?.[a.key]?.path_coords || []).forEach((p) => pts.push(p));
      if (pts.length < 2) { out[a.key] = null; return; }
      const lats = pts.map((p) => p[0]);
      const lngs = pts.map((p) => p[1]);
      out[a.key] = [[Math.min(...lats), Math.min(...lngs)], [Math.max(...lats), Math.max(...lngs)]];
    });
    return out;
  }, [from, to, results]);

  const best = useMemo(() => {
    if (!results) return null;
    const valid = ALGOS.map((a) => results[a.key]).filter((r) => r && !r.error && r.distance_m > 0);
    return valid.length ? valid.reduce((m, r) => (r.distance_m < m.distance_m ? r : m)) : null;
  }, [results]);

  const focusAlgo = ALGOS.find((a) => a.key === focused);

  // Snapping is the same for every algorithm, so read it from any result.
  const snap = results && ALGOS.map((a) => results[a.key]).find((r) => r?.source_coords);
  const offNetwork = snap && !loading
    ? [
        snap.source_snap_m > OFF_NETWORK_M && `start is ${(snap.source_snap_m / 1000).toFixed(2)} km`,
        snap.target_snap_m > OFF_NETWORK_M && `destination is ${(snap.target_snap_m / 1000).toFixed(2)} km`,
      ].filter(Boolean)
    : [];

  return (
    <div className="app dark rx-page">
      <header className="rx-header">
        <div className="rx-title">
          <button className="rx-btn" onClick={onBack}>← Back to simulation</button>
          <div>
            <h1>Route Explorer</h1>
            <p>Each routing algorithm on its own map, for the same start and destination.</p>
          </div>
        </div>
        <label className="rx-toggle">
          <input type="checkbox" checked={showExplored} onChange={(e) => setShowExplored(e.target.checked)} />
          Show explored nodes
        </label>
      </header>

      <div className="rx-controls">
        <span className="rx-label">Corridor</span>
        {CORRIDORS.map((c) => (
          <button key={c.id} className={`rx-pill ${corridorId === c.id ? 'active' : ''}`} onClick={() => chooseCorridor(c)}>
            {c.name}
          </button>
        ))}
        <button className={`rx-pill ${picking ? 'active picking' : corridorId === 'custom' ? 'active' : ''}`} onClick={() => setPicking(picking ? null : 'from')}>
          {picking === 'from' ? 'Click a map to set the start…' : picking === 'to' ? 'Now click to set the destination…' : '📍 Pick points on map'}
        </button>
        <button className="rx-btn rx-run" onClick={() => run()} disabled={loading || !to}>
          {loading ? 'Computing…' : 'Re-run'}
        </button>
      </div>

      {error && <div className="rx-error-bar">{error}</div>}
      {offNetwork.length > 0 && (
        <div className="rx-warn-bar">
          Outside the road network: the {offNetwork.join(' and the ')} from the nearest road, so routes use the
          closest road point instead (dashed line). The road graph covers about 4 km around central Pune.
        </div>
      )}

      <div className="rx-grid">
        {ALGOS.map((algo) => {
          const data = results?.[algo.key];
          return (
            <section key={algo.key} className="rx-card" style={{ '--algo': algo.color }}>
              <div className="rx-card-head">
                <div>
                  <h2><span className="rx-dot" />{algo.name}</h2>
                  <span className="rx-kind">{algo.kind} · {algo.complexity}</span>
                </div>
                <button className="rx-btn rx-small" onClick={() => setFocused(algo.key)} title="Open larger map">⤢ Expand</button>
              </div>
              <div className="rx-map-wrap">
                <AlgoMap algo={algo} data={data} from={from} to={to} bounds={boundsByAlgo[algo.key]} showExplored={showExplored} picking={!!picking} onPick={handlePick} />
                {loading && <div className="rx-loading">Computing…</div>}
              </div>
              <Metrics data={loading ? null : data} best={best} />
            </section>
          );
        })}
      </div>

      {focusAlgo && (
        <div className="rx-focus-backdrop" onClick={() => setFocused(null)}>
          <div className="rx-focus" style={{ '--algo': focusAlgo.color }} onClick={(e) => e.stopPropagation()}>
            <div className="rx-card-head">
              <div>
                <h2><span className="rx-dot" />{focusAlgo.name}</h2>
                <span className="rx-kind">{focusAlgo.kind} · {focusAlgo.complexity}</span>
              </div>
              <div className="rx-focus-nav">
                {ALGOS.map((a) => (
                  <button key={a.key} className={`rx-pill ${a.key === focused ? 'active' : ''}`} onClick={() => setFocused(a.key)}>{a.name}</button>
                ))}
                <button className="rx-btn" onClick={() => setFocused(null)}>✕</button>
              </div>
            </div>
            <p className="rx-note">{focusAlgo.note}</p>
            <div className="rx-map-wrap rx-map-large">
              <AlgoMap key={focusAlgo.key} algo={focusAlgo} data={results?.[focusAlgo.key]} from={from} to={to} bounds={boundsByAlgo[focusAlgo.key]} showExplored={showExplored} picking={false} onPick={() => {}} large />
            </div>
            <Metrics data={results?.[focusAlgo.key]} best={best} />
          </div>
        </div>
      )}
    </div>
  );
}
