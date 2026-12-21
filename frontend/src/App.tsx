import { useEffect, useRef, useState } from 'react';
import {
  ReactFlow,
  Background,
  Controls,
  MiniMap,
  Handle,
  Position,
  type Node,
  type Edge,
  type NodeProps,
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import './App.css';

const API_URL = 'http://127.0.0.1:8000';

// ─────────────────────────── Types ───────────────────────────────────────────

type DeviceType = 'pc' | 'switch' | 'router';

type DeviceData = {
  label: string;
  deviceType: DeviceType;
  ip: string | null;
  subnet: string | null;
  status: string;
};

type LinkData = {
  source: string;
  target: string;
  latency: number;
  bandwidth: number;
  status: string;
};

type PCDevice = {
  id: string;
  type: 'pc';
  ip: string;
  subnet: string;
  label: string;
};

type TopologyResponse = {
  devices: {
    id: string;
    type: DeviceType;
    ip: string | null;
    subnet: string | null;
    label: string;
  }[];
  links: LinkData[];
  failed_links: string[][];
};

type RiskLevel = 'Low' | 'Moderate' | 'High' | 'Critical';

type RiskLink = {
  source: string;
  target: string;
  latency_ms: number;
  bandwidth_mbps: number;
  status: string;
  risk_score: number;
  risk_level: RiskLevel;
};

type RouteSummary = {
  path: string[];
  total_latency_ms: number;
  risk_scores: number[];
  average_risk_score: number;
  route_cost: number;
  route_type: 'Normal' | 'Predicted Safer Route' | 'Recovery Route';
  reason: string;
};

type RoutesResponse = {
  source: string;
  target: string;
  source_ip: string;
  target_ip: string;
  route_cost_weights: { latency: number; risk: number };
  normal_route: RouteSummary;
  predicted_safer_route: RouteSummary | null;
  recovery_route: RouteSummary | null;
  selected_route: RouteSummary;
  failed_links: string[][];
  network_status: string;
};

// ─────────────────────── Layout positions ────────────────────────────────────

const positions: Record<string, { x: number; y: number }> = {
  PC1: { x: 30, y: 200 },
  SW1: { x: 200, y: 200 },
  R1:  { x: 380, y: 200 },
  R2:  { x: 560, y: 80  },
  R3:  { x: 560, y: 340 },
  SW2: { x: 740, y: 80  },
  SW3: { x: 740, y: 340 },
  PC2: { x: 920, y: 80  },
  PC3: { x: 920, y: 340 },
};

const getDefaultPosition = (id: string, index: number) => {
  if (positions[id]) return positions[id];
  return { x: 100 + (index % 4) * 200, y: 100 + Math.floor(index / 4) * 160 };
};

// ─────────────────────────── Colours ─────────────────────────────────────────

const riskColors: Record<RiskLevel, string> = {
  Low:      '#35d399',
  Moderate: '#fbbf24',
  High:     '#fb923c',
  Critical: '#f87171',
};

const routeColors = {
  normal:    '#38bdf8',
  predicted: '#fbbf24',
  recovery:  '#c084fc',
  failed:    '#ef4444',
};

const deviceColors: Record<DeviceType, string> = {
  pc:     '#10b981',
  switch: '#3b82f6',
  router: '#8b5cf6',
};

const deviceIcons: Record<DeviceType, string> = {
  pc:     '💻',
  switch: '🔀',
  router: '📡',
};

// ─────────────────────────── Helpers ─────────────────────────────────────────

const getLinkId = (s: string, t: string) => {
  const [a, b] = [s, t].sort();
  return `${a}-${b}`;
};

function pathContainsEdge(path: string[] | undefined, edge: Edge) {
  if (!path) return false;
  return path.some(
    (node, i) =>
      i < path.length - 1 &&
      ((node === edge.source && path[i + 1] === edge.target) ||
       (node === edge.target && path[i + 1] === edge.source)),
  );
}

// ─────────────────────────── Device node ─────────────────────────────────────

function DeviceNode({ data }: NodeProps<Node<DeviceData>>) {
  const color = deviceColors[data.deviceType];
  return (
    <div
      className="device-node"
      style={{ borderColor: color, boxShadow: `0 0 18px ${color}33` }}
    >
      <Handle type="target" position={Position.Top} />
      <Handle type="target" position={Position.Left} />
      <div className="device-icon" style={{ background: `${color}22`, color }}>
        {deviceIcons[data.deviceType]}
      </div>
      <strong>{data.label}</strong>
      {data.ip && <span className="device-ip">{data.ip}</span>}
      <span className="device-type-badge" style={{ background: `${color}22`, color }}>
        {data.deviceType.toUpperCase()}
      </span>
      <div className="router-status">
        <span
          className="status-dot"
          style={{ background: data.status === 'online' ? '#35d399' : '#ef4444' }}
        />
        {data.status === 'online' ? 'Online' : 'Failed'}
      </div>
      <Handle type="source" position={Position.Bottom} />
      <Handle type="source" position={Position.Right} />
    </div>
  );
}

const nodeTypes = { device: DeviceNode };

type PacketState = {
  path: string[];
  stepIndex: number;
  active: boolean;
  delivered: boolean | null;
};

// ─────────────────────────── App ─────────────────────────────────────────────

function App() {
  const [nodes, setNodes]             = useState<Node<DeviceData>[]>([]);
  const [edges, setEdges]             = useState<Edge[]>([]);
  const [pcs, setPcs]                 = useState<PCDevice[]>([]);
  const [apiStatus, setApiStatus]     = useState('Connecting...');
  const [lastUpdated, setLastUpdated] = useState('');

  const [routeSource, setRouteSource] = useState('PC1');
  const [routeTarget, setRouteTarget] = useState('PC2');

  const [selectedLinkId, setSelectedLinkId] = useState('');
  const [linkForm, setLinkForm] = useState({ source: 'SW1', target: 'R1', latency: 2, bandwidth: 100 });
  const [deviceForm, setDeviceForm] = useState({ id: '', type: 'pc' as DeviceType, ip: '', subnet: '' });

  const [actionMessage, setActionMessage] = useState('');
  const [actionError, setActionError]     = useState(false);
  const [actionLoading, setActionLoading] = useState(false);
  const [refreshToken, setRefreshToken]   = useState(0);

  const [riskResults, setRiskResults] = useState<RiskLink[]>([]);
  const [riskMethod, setRiskMethod]   = useState('');
  const [routeData, setRouteData]     = useState<RoutesResponse | null>(null);
  const [routeError, setRouteError]   = useState('');

  const [packet, setPacket]  = useState<PacketState | null>(null);
  const packetTimer           = useRef<ReturnType<typeof setInterval> | null>(null);

  // ── Load topology ───────────────────────────────────────────────────────────

  useEffect(() => {
    let cancelled = false;

    const loadDashboard = async () => {
      try {
        const [topoRes, riskRes] = await Promise.all([
          fetch(`${API_URL}/topology`),
          fetch(`${API_URL}/risk`),
        ]);

        if (!topoRes.ok) throw new Error(`Topology HTTP ${topoRes.status}`);
        const topology: TopologyResponse = await topoRes.json();
        if (cancelled) return;

        setNodes((currentNodes) =>
          topology.devices.map((device, index) => {
            const existing = currentNodes.find((n) => n.id === device.id);
            return {
              id:       device.id,
              type:     'device',
              position: existing?.position ?? getDefaultPosition(device.id, index),
              data: {
                label:      device.label || device.id,
                deviceType: device.type,
                ip:         device.ip,
                subnet:     device.subnet,
                status:     'online',
              },
            };
          }),
        );

        const failedSet = new Set<string>(
          topology.failed_links.map(([a, b]) => getLinkId(a, b)),
        );

        setEdges(
          topology.links.map((link) => {
            const edgeId = getLinkId(link.source, link.target);
            const active = !failedSet.has(edgeId);
            return {
              id:     edgeId,
              source: link.source,
              target: link.target,
              label:  `${link.latency}ms | ${link.bandwidth}Mbps`,
              animated: active,
              data: {
                status:    active ? 'active' : 'failed',
                latency:   link.latency,
                bandwidth: link.bandwidth,
              },
              style: {
                stroke:          active ? '#299fd0' : routeColors.failed,
                strokeWidth:     2,
                strokeDasharray: active ? '7 5' : '5 5',
              },
              labelStyle: { fill: active ? '#b9d8f0' : routeColors.failed },
            };
          }),
        );

        const pcList = topology.devices
          .filter((d) => d.type === 'pc')
          .map((d) => ({
            id:     d.id,
            type:   'pc' as const,
            ip:     d.ip ?? '',
            subnet: d.subnet ?? '',
            label:  d.label,
          }));
        setPcs(pcList);

        const pcIds = new Set(pcList.map((p) => p.id));
        setRouteSource((cur) => (pcIds.has(cur) ? cur : pcList[0]?.id ?? 'PC1'));
        setRouteTarget((cur) => {
          if (pcIds.has(cur) && cur !== routeSource) return cur;
          return pcList[1]?.id ?? pcList[0]?.id ?? 'PC2';
        });

        setApiStatus('Connected');
        setLastUpdated(new Date().toLocaleTimeString());

        if (riskRes.ok) {
          const riskData = await riskRes.json();
          if (!cancelled) {
            setRiskResults(riskData.results ?? []);
            setRiskMethod(riskData.method ?? '');
          }
        }
      } catch {
        if (!cancelled) setApiStatus('Offline');
      }
    };

    void loadDashboard();
    const id = window.setInterval(() => void loadDashboard(), 5000);
    return () => {
      cancelled = true;
      window.clearInterval(id);
    };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [refreshToken]);

  // ── Load routes ─────────────────────────────────────────────────────────────

  useEffect(() => {
    if (!routeSource || !routeTarget || routeSource === routeTarget) return;
    let cancelled = false;

    const loadRoutes = async () => {
      try {
        const q   = new URLSearchParams({ source: routeSource, target: routeTarget });
        const res = await fetch(`${API_URL}/routes?${q}`);
        if (!res.ok) {
          const err = await res.json();
          throw new Error(err.detail ?? `HTTP ${res.status}`);
        }
        const data: RoutesResponse = await res.json();
        if (!cancelled) { setRouteData(data); setRouteError(''); }
      } catch (err) {
        if (!cancelled) {
          setRouteData(null);
          setRouteError(err instanceof Error ? err.message : 'Unable to load route.');
        }
      }
    };

    void loadRoutes();
    const id = window.setInterval(() => void loadRoutes(), 5000);
    return () => { cancelled = true; window.clearInterval(id); };
  }, [routeSource, routeTarget, refreshToken]);

  // ── Edge colours ────────────────────────────────────────────────────────────

  useEffect(() => {
    setEdges((currentEdges) =>
      currentEdges.map((edge) => {
        const active     = edge.data?.status === 'active';
        const inRecovery = pathContainsEdge(routeData?.recovery_route?.path, edge);
        const inPred     = pathContainsEdge(routeData?.predicted_safer_route?.path, edge);
        const inNormal   = pathContainsEdge(routeData?.normal_route?.path, edge);
        const routeType  = !active ? 'failed' : inRecovery ? 'recovery' : inPred ? 'predicted' : inNormal ? 'normal' : undefined;

        const packetOnEdge =
          packet?.active &&
          packet.stepIndex > 0 &&
          packet.path[packet.stepIndex - 1] === edge.source &&
          packet.path[packet.stepIndex]     === edge.target;

        const stroke =
          packetOnEdge             ? '#f59e0b'           :
          routeType === 'failed'   ? routeColors.failed   :
          routeType === 'recovery' ? routeColors.recovery :
          routeType === 'predicted'? routeColors.predicted:
          routeType === 'normal'   ? routeColors.normal   :
          active ? '#299fd0' : routeColors.failed;

        return {
          ...edge,
          animated: active,
          style: {
            ...edge.style,
            stroke,
            strokeWidth:     (routeType || packetOnEdge) ? 4 : 2,
            strokeDasharray: routeType === 'failed' ? '5 5' : routeType === 'predicted' ? '10 6' : routeType === 'recovery' ? '3 4' : '7 5',
          },
          labelStyle: { ...edge.labelStyle, fill: packetOnEdge ? '#f59e0b' : stroke },
          data: { ...edge.data, routeType },
        };
      }),
    );
  }, [routeData, packet]);

  // ── Packet animation ────────────────────────────────────────────────────────

  const sendPacket = async () => {
    if (!routeSource || !routeTarget || routeSource === routeTarget) return;
    if (packetTimer.current) clearInterval(packetTimer.current);
    setActionMessage(''); setActionError(false);

    try {
      const q   = new URLSearchParams({ source: routeSource, target: routeTarget, packet_count: '1' });
      const res = await fetch(`${API_URL}/simulate?${q}`);
      if (!res.ok) {
        const err = await res.json();
        setActionError(true);
        setActionMessage(err.detail ?? 'Simulation failed.');
        return;
      }
      const data = await res.json();
      const path: string[] = data.path;

      setPacket({ path, stepIndex: 0, active: true, delivered: null });

      let step = 0;
      packetTimer.current = setInterval(() => {
        step++;
        if (step >= path.length) {
          clearInterval(packetTimer.current!);
          const delivered = data.packets_delivered > 0;
          setPacket({ path, stepIndex: path.length - 1, active: false, delivered });
          setActionMessage(
            delivered
              ? '\u2705 Packet delivered: ' + path.join(' \u2192 ') + ' (' + data.route_latency_ms + ' ms)'
              : '\u274C Packet lost in transit',
          );
          setActionError(!delivered);
          setRefreshToken((t) => t + 1);
        } else {
          setPacket({ path, stepIndex: step, active: true, delivered: null });
        }
      }, 600);
    } catch (err) {
      setActionError(true);
      setActionMessage(err instanceof Error ? err.message : 'Simulation failed.');
    }
  };

  // ── Link fail / restore ─────────────────────────────────────────────────────

  const changeLinkStatus = async (action: 'fail' | 'restore') => {
    const link = edges.find((e) => e.id === selectedLinkId);
    if (!link || actionLoading) return;
    setActionLoading(true); setActionMessage(''); setActionError(false);
    try {
      const q   = new URLSearchParams({ source: link.source, target: link.target });
      const res = await fetch(`${API_URL}/link/${action}?${q}`, { method: 'POST' });
      const result = await res.json();
      if (!res.ok) throw new Error(result.detail ?? 'Link operation failed.');
      setActionMessage(result.message ?? 'Link operation completed.');
      setRefreshToken((t) => t + 1);
    } catch (err) {
      setActionError(true);
      setActionMessage(err instanceof Error ? err.message : 'Link operation failed.');
    } finally {
      setActionLoading(false);
    }
  };

  // ── Add device ──────────────────────────────────────────────────────────────

  const addDevice = async () => {
    const id = deviceForm.id.trim();
    if (!id || actionLoading) return;
    setActionLoading(true); setActionMessage(''); setActionError(false);
    try {
      const res = await fetch(`${API_URL}/topology/device`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id, type: deviceForm.type, ip: deviceForm.ip || null, subnet: deviceForm.subnet || null, label: id }),
      });
      const result = await res.json();
      if (!res.ok) throw new Error(result.detail ?? 'Unable to add device.');
      setActionMessage(result.message ?? `Device ${id} added.`);
      setDeviceForm({ id: '', type: 'pc', ip: '', subnet: '' });
      setRefreshToken((t) => t + 1);
    } catch (err) {
      setActionError(true);
      setActionMessage(err instanceof Error ? err.message : 'Unable to add device.');
    } finally {
      setActionLoading(false);
    }
  };

  // ── Add link ────────────────────────────────────────────────────────────────

  const addLink = async () => {
    if (!linkForm.source || !linkForm.target || linkForm.source === linkForm.target || actionLoading) {
      setActionError(true); setActionMessage('Choose two different devices.'); return;
    }
    setActionLoading(true); setActionMessage(''); setActionError(false);
    try {
      const res = await fetch(`${API_URL}/topology/link`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(linkForm),
      });
      const result = await res.json();
      if (!res.ok) throw new Error(result.detail ?? 'Unable to add link.');
      setActionMessage(result.message ?? 'Link added.');
      setSelectedLinkId(getLinkId(linkForm.source, linkForm.target));
      setRefreshToken((t) => t + 1);
    } catch (err) {
      setActionError(true);
      setActionMessage(err instanceof Error ? err.message : 'Unable to add link.');
    } finally {
      setActionLoading(false);
    }
  };

  // ── Reset topology ──────────────────────────────────────────────────────────

  const resetTopology = async () => {
    setActionLoading(true); setActionMessage(''); setActionError(false);
    try {
      const res = await fetch(`${API_URL}/topology/reset`, { method: 'POST' });
      const result = await res.json();
      if (!res.ok) throw new Error(result.detail ?? 'Unable to reset.');
      setActionMessage(result.message ?? 'Topology reset.');
      setRouteSource('PC1'); setRouteTarget('PC2');
      setSelectedLinkId(''); setPacket(null);
      setRefreshToken((t) => t + 1);
    } catch (err) {
      setActionError(true);
      setActionMessage(err instanceof Error ? err.message : 'Unable to reset.');
    } finally {
      setActionLoading(false);
    }
  };

  // ── Derived ─────────────────────────────────────────────────────────────────

  const activeLinks    = edges.filter((e) => e.data?.status === 'active').length;
  const failedLinks    = edges.length - activeLinks;
  const networkHealthy = failedLinks === 0;
  const selectedLink   = edges.find((e) => e.id === selectedLinkId);

  const riskCounts: Record<RiskLevel, number> = { Low: 0, Moderate: 0, High: 0, Critical: 0 };
  riskResults.forEach((r) => { riskCounts[r.risk_level]++; });

  // ── Styles ──────────────────────────────────────────────────────────────────

  const panelStyle: React.CSSProperties      = { marginBottom: '22px', padding: '22px 24px', borderRadius: '16px', border: '1px solid #20324a', background: '#0c1829' };
  const selectStyle: React.CSSProperties     = { padding: '10px', borderRadius: '9px', background: '#15243a', color: '#e7eef9', border: '1px solid #31445e', minWidth: '180px' };
  const inputStyle: React.CSSProperties      = { padding: '10px', borderRadius: '9px', background: '#15243a', color: '#e7eef9', border: '1px solid #31445e', minWidth: '80px' };
  const btnStyle: React.CSSProperties        = { padding: '10px 18px', borderRadius: '9px', border: '1px solid #31445e', background: '#15243a', color: '#e7eef9', cursor: 'pointer' };
  const primaryBtn: React.CSSProperties      = { ...btnStyle, background: 'linear-gradient(135deg,#0ea5e9,#2563eb)', border: 'none', fontWeight: 700 };
  const dangerBtn: React.CSSProperties       = { ...btnStyle, background: '#7f1d1d', borderColor: '#ef4444', color: '#fca5a5' };
  const successBtn: React.CSSProperties      = { ...btnStyle, background: '#064e3b', borderColor: '#35d399', color: '#6ee7b7' };
  const bodyCellStyle: React.CSSProperties   = { padding: '10px 14px', borderBottom: '1px solid #1e3a55', fontSize: '13px' };
  const subHeadStyle: React.CSSProperties    = { margin: '0 0 12px', fontSize: '14px', color: '#8fa3bd' };

  // ── Render ──────────────────────────────────────────────────────────────────

  return (
    <main className="app-shell">
      {/* Top bar */}
      <header className="topbar">
        <div className="brand">
          <div className="brand-mark">🌐</div>
          <div>
            <h1>Self-Healing Network Simulator</h1>
            <p>PC-to-PC routing via Switches &amp; Routers &mdash; Dijkstra &middot; Risk-aware &middot; Self-healing</p>
          </div>
        </div>
        <div className="system-status">
          <span className="status-dot" style={{ background: apiStatus === 'Connected' ? '#35d399' : '#ef4444' }} />
          {apiStatus === 'Connected' ? 'SYSTEM ONLINE' : 'CONNECTING…'}
        </div>
      </header>

      {/* Summary cards */}
      <div className="summary-grid">
        <div className="metric-card">
          <span className="metric-label">DEVICES</span>
          <strong>{nodes.length}</strong>
          <p className="metric-note">
            {pcs.length} PCs &middot;&nbsp;
            {nodes.filter((n) => n.data.deviceType === 'switch').length} Switches &middot;&nbsp;
            {nodes.filter((n) => n.data.deviceType === 'router').length} Routers
          </p>
        </div>
        <div className="metric-card">
          <span className="metric-label">LINKS</span>
          <strong>{activeLinks}</strong>
          <p className="metric-note">{failedLinks > 0 ? `${failedLinks} failed` : 'All operational'}</p>
        </div>
        <div className="metric-card">
          <span className="metric-label">NETWORK HEALTH</span>
          <strong style={{ color: networkHealthy ? '#55dfaa' : '#f87171' }}>
            {networkHealthy ? 'Healthy' : 'Degraded'}
          </strong>
          <p className="metric-note">{networkHealthy ? 'No failures detected' : `${failedLinks} link(s) down`}</p>
        </div>
        <div className="metric-card">
          <span className="metric-label">ROUTE STATUS</span>
          <strong style={{ fontSize: '16px', marginTop: '10px', display: 'block', color: '#c084fc' }}>
            {routeData ? routeData.selected_route.route_type : '—'}
          </strong>
          <p className="metric-note">
            {routeData
              ? `${routeData.source} → ${routeData.target} · ${routeData.selected_route.total_latency_ms} ms`
              : 'Select PCs to load route'}
          </p>
        </div>
      </div>

      {/* Packet transmission */}
      <section style={panelStyle}>
        <div className="panel-heading" style={{ padding: '0 0 18px', borderBottom: '1px solid #20324a', marginBottom: '18px' }}>
          <div>
            <h2>📦 Packet Transmission</h2>
            <p>Select source and destination PCs (only PCs may be endpoints)</p>
          </div>
          {packet && !packet.active && (
            <span style={{
              padding: '7px 14px', borderRadius: '8px', fontWeight: 700, fontSize: '13px',
              background: packet.delivered ? '#064e3b' : '#7f1d1d',
              color:      packet.delivered ? '#6ee7b7' : '#fca5a5',
            }}>
              {packet.delivered ? '✅ Delivered' : '❌ Lost'}
            </span>
          )}
        </div>

        <div style={{ display: 'flex', gap: '14px', flexWrap: 'wrap', alignItems: 'flex-end', marginBottom: '16px' }}>
          <div>
            <label style={{ display: 'block', color: '#91a6c1', fontSize: '11px', marginBottom: '6px', letterSpacing: '1px' }}>
              SOURCE PC
            </label>
            <select
              id="source-pc-select"
              value={routeSource}
              onChange={(e) => setRouteSource(e.target.value)}
              style={selectStyle}
            >
              {pcs.map((pc) => (
                <option key={pc.id} value={pc.id}>
                  {pc.id} ({pc.ip})
                </option>
              ))}
            </select>
          </div>

          <div style={{ color: '#38bdf8', fontSize: '24px', paddingBottom: '4px' }}>→</div>

          <div>
            <label style={{ display: 'block', color: '#91a6c1', fontSize: '11px', marginBottom: '6px', letterSpacing: '1px' }}>
              DESTINATION PC
            </label>
            <select
              id="dest-pc-select"
              value={routeTarget}
              onChange={(e) => setRouteTarget(e.target.value)}
              style={selectStyle}
            >
              {pcs
                .filter((pc) => pc.id !== routeSource)
                .map((pc) => (
                  <option key={pc.id} value={pc.id}>
                    {pc.id} ({pc.ip})
                  </option>
                ))}
            </select>
          </div>

          <button
            id="send-packet-btn"
            onClick={() => { void sendPacket(); }}
            style={primaryBtn}
            disabled={actionLoading || routeSource === routeTarget}
          >
            {packet?.active ? '📡 Transmitting…' : '🚀 Send Packet'}
          </button>
        </div>

        {packet && (
          <div style={{ padding: '14px', borderRadius: '10px', background: '#0a1e35', border: '1px solid #20324a' }}>
            <div style={{ color: '#91a6c1', fontSize: '11px', letterSpacing: '1px', marginBottom: '10px' }}>PACKET ROUTE</div>
            <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '8px' }}>
              {packet.path.map((nodeId, i) => {
                const isCurrent = packet.active && i === packet.stepIndex;
                const isPassed  = i < packet.stepIndex || (!packet.active && packet.delivered === true);
                const dev       = nodes.find((n) => n.id === nodeId);
                const devColor  = dev ? deviceColors[dev.data.deviceType] : '#38bdf8';
                return (
                  <span key={`${nodeId}-${i}`} style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                    <span style={{
                      padding: '5px 12px', borderRadius: '7px', fontSize: '13px', fontWeight: 700,
                      background: isCurrent ? '#f59e0b22' : isPassed ? `${devColor}22` : '#15243a',
                      color:      isCurrent ? '#f59e0b'   : isPassed ? devColor       : '#94a3b8',
                      border:     `1px solid ${isCurrent ? '#f59e0b' : isPassed ? devColor : '#31445e'}`,
                      transition: 'all 0.3s',
                      boxShadow:  isCurrent ? '0 0 12px #f59e0b66' : 'none',
                    }}>
                      {isCurrent ? '📦 ' : ''}{nodeId}
                    </span>
                    {i < packet.path.length - 1 && (
                      <span style={{ color: '#38bdf8', fontSize: '18px' }}>→</span>
                    )}
                  </span>
                );
              })}
            </div>
            {!packet.active && (
              <p style={{ marginTop: '12px', fontSize: '13px', color: packet.delivered ? '#6ee7b7' : '#fca5a5' }}>
                {packet.delivered
                  ? `✅ Packet successfully delivered from ${routeSource} to ${routeTarget}`
                  : '❌ Packet lost during transmission'}
              </p>
            )}
          </div>
        )}

        {actionMessage && (
          <div style={{
            marginTop: '14px', padding: '12px 16px', borderRadius: '9px',
            background: actionError ? '#7f1d1d22' : '#064e3b22',
            border:     `1px solid ${actionError ? '#ef4444' : '#35d399'}`,
            color:      actionError ? '#fca5a5' : '#6ee7b7',
            fontSize:   '13px',
          }}>
            {actionMessage}
          </div>
        )}
      </section>

      {/* Predictive route */}
      <section style={panelStyle}>
        <div className="panel-heading" style={{ padding: '0 0 16px' }}>
          <div>
            <h2>🔀 Predictive Route Selection</h2>
            <p>
              {routeSource} ({pcs.find((p) => p.id === routeSource)?.ip ?? '—'})
              &nbsp;→&nbsp;
              {routeTarget} ({pcs.find((p) => p.id === routeTarget)?.ip ?? '—'})
            </p>
          </div>
          {routeData && <span className="route-type-badge">{routeData.selected_route.route_type}</span>}
        </div>

        {routeError ? (
          <p role="alert" style={{ color: '#fca5a5' }}>Route unavailable: {routeError}</p>
        ) : !routeData ? (
          <p style={{ color: '#94a3b8' }}>Loading route information…</p>
        ) : (
          <>
            <div className="route-grid">
              {[routeData.normal_route, routeData.predicted_safer_route, routeData.recovery_route].map(
                (route, idx) =>
                  route ? (
                    <article className="route-card" key={route.route_type}>
                      <div className="route-card-heading">
                        <strong>{route.route_type}</strong>
                        <span>{route.total_latency_ms} ms</span>
                      </div>
                      <p className="route-path">{route.path.join(' → ')}</p>
                      <p>Avg risk: {route.average_risk_score.toFixed(1)}/100 &middot; Cost: {route.route_cost.toFixed(4)}</p>
                      <small>{route.reason}</small>
                    </article>
                  ) : (
                    <article className="route-card route-card-muted" key={`no-route-${idx}`}>
                      <strong>No preferable alternative</strong>
                      <p>No route with lower composite cost found.</p>
                    </article>
                  ),
              )}
            </div>

            <div className="route-selection">
              <strong>Selected: {routeData.selected_route.route_type}</strong>
              <span>{routeData.selected_route.path.join(' → ')}</span>
              <span>{routeData.selected_route.reason}</span>
              <small>Weights: {routeData.route_cost_weights.latency} latency / {routeData.route_cost_weights.risk} risk</small>
            </div>
          </>
        )}
      </section>

      {/* Live topology */}
      <section className="network-panel">
        <div className="panel-heading">
          <div>
            <h2>🗺️ Live Network Topology</h2>
            <p>Drag nodes to rearrange &middot; Click a link to select it &middot; Colours indicate device type</p>
          </div>
          <div style={{ display: 'flex', gap: '12px', flexWrap: 'wrap', fontSize: '12px' }}>
            <span style={{ color: '#10b981' }}>💻 PC/Host</span>
            <span style={{ color: '#3b82f6' }}>🔀 Switch</span>
            <span style={{ color: '#8b5cf6' }}>📡 Router</span>
          </div>
        </div>

        <div className="topology-canvas">
          <ReactFlow
            nodes={nodes}
            edges={edges}
            nodeTypes={nodeTypes}
            onNodesChange={(changes) => {
              setNodes((current) =>
                current.map((node) => {
                  const change = changes.find(
                    (c) => 'id' in c && c.id === node.id && c.type === 'position',
                  );
                  if (change && 'position' in change && change.position) {
                    return { ...node, position: change.position };
                  }
                  return node;
                }),
              );
            }}
            onEdgeClick={(_, edge) => setSelectedLinkId(edge.id)}
            fitView
            fitViewOptions={{ padding: 0.2 }}
            minZoom={0.3}
            maxZoom={2}
          >
            <Background color="#26354a" gap={22} />
            <Controls />
            <MiniMap zoomable pannable />
          </ReactFlow>
        </div>

        <footer className="topology-footer">
          <span><i className="legend-line" style={{ background: routeColors.normal }}    /> Normal route</span>
          <span><i className="legend-line" style={{ background: routeColors.predicted }} /> Predicted safer</span>
          <span><i className="legend-line" style={{ background: routeColors.recovery }}  /> Recovery route</span>
          <span><i className="legend-line" style={{ background: routeColors.failed }}    /> Failed link</span>
          <span><i className="legend-line" style={{ background: '#f59e0b' }}             /> Packet in transit</span>
          {selectedLink && (
            <span>
              Selected: {selectedLink.source} ↔ {selectedLink.target}&nbsp;
              ({(selectedLink.data?.status as string) ?? 'unknown'})
            </span>
          )}
          <span>{lastUpdated ? `Updated: ${lastUpdated}` : 'Waiting…'}</span>
        </footer>
      </section>

      {/* Controls */}
      <section style={{ ...panelStyle, marginTop: '22px' }}>
        <div className="panel-heading" style={{ padding: '0 0 18px', borderBottom: '1px solid #20324a', marginBottom: '18px' }}>
          <div><h2>⚙️ Network Controls</h2><p>Manage topology, simulate failures, and restore links</p></div>
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(280px,1fr))', gap: '20px' }}>

          {/* Link control */}
          <div style={{ padding: '16px', border: '1px solid #20324a', borderRadius: '12px' }}>
            <h3 style={subHeadStyle}>🔗 LINK CONTROL</h3>
            <p style={{ fontSize: '12px', color: '#64748b', marginBottom: '10px' }}>
              {selectedLink
                ? `Selected: ${selectedLink.source} ↔ ${selectedLink.target} (${(selectedLink.data?.status as string) ?? '?'})`
                : 'Click a link in the topology to select it'}
            </p>
            <div style={{ display: 'flex', gap: '8px' }}>
              <button id="fail-link-btn" style={dangerBtn} disabled={!selectedLink || actionLoading} onClick={() => { void changeLinkStatus('fail'); }}>
                Fail Link
              </button>
              <button id="restore-link-btn" style={successBtn} disabled={!selectedLink || actionLoading} onClick={() => { void changeLinkStatus('restore'); }}>
                Restore Link
              </button>
            </div>
          </div>

          {/* Add device */}
          <div style={{ padding: '16px', border: '1px solid #20324a', borderRadius: '12px' }}>
            <h3 style={subHeadStyle}>➕ ADD DEVICE</h3>
            <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
              <div style={{ display: 'flex', gap: '8px' }}>
                <input
                  id="device-id-input"
                  placeholder="ID (e.g. PC4)"
                  value={deviceForm.id}
                  onChange={(e) => setDeviceForm({ ...deviceForm, id: e.target.value })}
                  style={{ ...inputStyle, flex: 1 }}
                />
                <select
                  id="device-type-select"
                  value={deviceForm.type}
                  onChange={(e) => setDeviceForm({ ...deviceForm, type: e.target.value as DeviceType })}
                  style={selectStyle}
                >
                  <option value="pc">PC / Host</option>
                  <option value="switch">Switch</option>
                  <option value="router">Router</option>
                </select>
              </div>
              {deviceForm.type === 'pc' && (
                <div style={{ display: 'flex', gap: '8px' }}>
                  <input
                    id="device-ip-input"
                    placeholder="IP (192.168.4.10)"
                    value={deviceForm.ip}
                    onChange={(e) => setDeviceForm({ ...deviceForm, ip: e.target.value })}
                    style={{ ...inputStyle, flex: 1 }}
                  />
                  <input
                    id="device-subnet-input"
                    placeholder="Subnet (192.168.4.0/24)"
                    value={deviceForm.subnet}
                    onChange={(e) => setDeviceForm({ ...deviceForm, subnet: e.target.value })}
                    style={{ ...inputStyle, flex: 1 }}
                  />
                </div>
              )}
              <button id="add-device-btn" style={primaryBtn} onClick={() => { void addDevice(); }} disabled={!deviceForm.id.trim() || actionLoading}>
                Add Device
              </button>
            </div>
          </div>

          {/* Connect devices */}
          <div style={{ padding: '16px', border: '1px solid #20324a', borderRadius: '12px' }}>
            <h3 style={subHeadStyle}>🔌 CONNECT DEVICES</h3>
            <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
              <div style={{ display: 'flex', gap: '8px' }}>
                <select id="link-source-select" value={linkForm.source} onChange={(e) => setLinkForm({ ...linkForm, source: e.target.value })} style={{ ...selectStyle, flex: 1 }}>
                  {nodes.map((n) => <option key={n.id} value={n.id}>{n.id}</option>)}
                </select>
                <select id="link-target-select" value={linkForm.target} onChange={(e) => setLinkForm({ ...linkForm, target: e.target.value })} style={{ ...selectStyle, flex: 1 }}>
                  {nodes.map((n) => <option key={n.id} value={n.id}>{n.id}</option>)}
                </select>
              </div>
              <div style={{ display: 'flex', gap: '8px' }}>
                <input id="link-latency-input" type="number" min={1} max={1000} placeholder="Latency ms" value={linkForm.latency} onChange={(e) => setLinkForm({ ...linkForm, latency: Number(e.target.value) })} style={{ ...inputStyle, flex: 1 }} />
                <input id="link-bandwidth-input" type="number" min={1} max={1000} placeholder="Bandwidth Mbps" value={linkForm.bandwidth} onChange={(e) => setLinkForm({ ...linkForm, bandwidth: Number(e.target.value) })} style={{ ...inputStyle, flex: 1 }} />
              </div>
              <button id="add-link-btn" style={primaryBtn} onClick={() => { void addLink(); }} disabled={actionLoading}>Connect</button>
            </div>
          </div>

          {/* Reset */}
          <div style={{ padding: '16px', border: '1px solid #20324a', borderRadius: '12px' }}>
            <h3 style={subHeadStyle}>🔄 RESET TOPOLOGY</h3>
            <p style={{ fontSize: '12px', color: '#64748b', marginBottom: '12px' }}>
              Restore the default topology: PC1/PC2/PC3 connected through SW1/SW2/SW3 and R1/R2/R3.
              All failed links will be restored.
            </p>
            <button id="reset-topology-btn" style={dangerBtn} onClick={() => { void resetTopology(); }} disabled={actionLoading}>
              Reset Topology
            </button>
          </div>
        </div>

        {actionMessage && (
          <div style={{
            marginTop: '16px', padding: '12px 16px', borderRadius: '9px',
            background: actionError ? '#7f1d1d22' : '#064e3b22',
            border:     `1px solid ${actionError ? '#ef4444' : '#35d399'}`,
            color:      actionError ? '#fca5a5' : '#6ee7b7',
            fontSize:   '13px',
          }}>
            {actionMessage}
          </div>
        )}
      </section>

      {/* Risk table */}
      <section style={panelStyle}>
        <div className="panel-heading" style={{ padding: '0 0 16px' }}>
          <div><h2>⚠️ Link Risk Analysis</h2><p>Rule-based risk estimation per link &mdash; click a row to select that link</p></div>
          <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
            {(Object.entries(riskCounts) as [RiskLevel, number][]).map(([level, count]) => (
              <span key={level} style={{ padding: '4px 10px', borderRadius: '20px', fontSize: '11px', fontWeight: 700, background: `${riskColors[level]}20`, color: riskColors[level] }}>
                {count} {level}
              </span>
            ))}
          </div>
        </div>

        {riskResults.length > 0 && (
          <div style={{ overflowX: 'auto' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse' }}>
              <thead>
                <tr style={{ borderBottom: '1px solid #20324a', color: '#8fa3bd', fontSize: '11px', letterSpacing: '1px' }}>
                  {['LINK', 'LATENCY', 'BANDWIDTH', 'STATUS', 'RISK SCORE', 'LEVEL'].map((h) => (
                    <th key={h} style={{ padding: '10px 14px', textAlign: 'left', fontWeight: 500 }}>{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {riskResults.map((risk) => (
                  <tr
                    key={`${risk.source}-${risk.target}`}
                    style={{ cursor: 'pointer', background: selectedLinkId === getLinkId(risk.source, risk.target) ? '#1e3a5530' : 'transparent' }}
                    onClick={() => setSelectedLinkId(getLinkId(risk.source, risk.target))}
                  >
                    <td style={bodyCellStyle}>{risk.source} ↔ {risk.target}</td>
                    <td style={bodyCellStyle}>{risk.latency_ms} ms</td>
                    <td style={bodyCellStyle}>{risk.bandwidth_mbps} Mbps</td>
                    <td style={bodyCellStyle}>
                      <span style={{ color: risk.status === 'failed' ? '#f87171' : '#35d399', fontWeight: 700 }}>
                        {risk.status === 'failed' ? '✗ Failed' : '✓ Active'}
                      </span>
                    </td>
                    <td style={bodyCellStyle}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                        <div style={{ flex: 1, height: '6px', background: '#1e3a55', borderRadius: '5px', overflow: 'hidden' }}>
                          <div style={{ width: `${Math.min(100, risk.risk_score)}%`, height: '100%', background: riskColors[risk.risk_level] }} />
                        </div>
                        <strong>{Number(risk.risk_score).toFixed(0)}/100</strong>
                      </div>
                    </td>
                    <td style={bodyCellStyle}>
                      <span style={{ display: 'inline-block', padding: '5px 9px', borderRadius: '6px', background: `${riskColors[risk.risk_level]}20`, color: riskColors[risk.risk_level], fontSize: '12px', fontWeight: 700 }}>
                        {risk.risk_level}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <p style={{ color: '#94a3b8', fontSize: '12px', marginTop: '14px' }}>
          Method: {riskMethod || 'Waiting for risk data'}.
        </p>
      </section>
    </main>
  );
}

export default App;
