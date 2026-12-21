from fastapi import FastAPI, HTTPException, Query
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, Field
import networkx as nx
import random

app = FastAPI(
    title="Self-Healing Network API",
    description="Network topology with PCs, Switches, and Routers — shortest-path routing, packet simulation, and link recovery",
    version="2.0.0",
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=[
        "http://localhost:5173",
        "http://127.0.0.1:5173",
    ],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

BASE_DEVICES = [
    {"id": "PC1", "type": "pc",     "ip": "192.168.1.10", "subnet": "192.168.1.0/24", "label": "PC1"},
    {"id": "PC2", "type": "pc",     "ip": "192.168.2.10", "subnet": "192.168.2.0/24", "label": "PC2"},
    {"id": "PC3", "type": "pc",     "ip": "192.168.3.10", "subnet": "192.168.3.0/24", "label": "PC3"},
    {"id": "SW1", "type": "switch", "ip": None,           "subnet": "192.168.1.0/24", "label": "Switch 1"},
    {"id": "SW2", "type": "switch", "ip": None,           "subnet": "192.168.2.0/24", "label": "Switch 2"},
    {"id": "SW3", "type": "switch", "ip": None,           "subnet": "192.168.3.0/24", "label": "Switch 3"},
    {"id": "R1",  "type": "router", "ip": "10.0.0.1",     "subnet": None,             "label": "Router 1"},
    {"id": "R2",  "type": "router", "ip": "10.0.0.2",     "subnet": None,             "label": "Router 2"},
    {"id": "R3",  "type": "router", "ip": "10.0.0.3",     "subnet": None,             "label": "Router 3"},
]

BASE_LINKS = [
    {"source": "PC1", "target": "SW1", "latency": 1,  "bandwidth": 1000},
    {"source": "SW1", "target": "R1",  "latency": 2,  "bandwidth": 1000},
    {"source": "R1",  "target": "R2",  "latency": 10, "bandwidth": 100},
    {"source": "R1",  "target": "R3",  "latency": 8,  "bandwidth": 80},
    {"source": "R2",  "target": "SW2", "latency": 2,  "bandwidth": 1000},
    {"source": "SW2", "target": "PC2", "latency": 1,  "bandwidth": 1000},
    {"source": "R3",  "target": "SW3", "latency": 2,  "bandwidth": 1000},
    {"source": "SW3", "target": "PC3", "latency": 1,  "bandwidth": 1000},
    {"source": "R2",  "target": "R3",  "latency": 12, "bandwidth": 60},
]

DEVICES = [d.copy() for d in BASE_DEVICES]
LINKS   = [l.copy() for l in BASE_LINKS]
FAILED_LINKS = set()

LATENCY_WEIGHT = 0.6
RISK_WEIGHT    = 0.4


class DeviceCreateRequest(BaseModel):
    id:     str = Field(..., min_length=1, max_length=20)
    type:   str = Field(..., pattern="^(pc|switch|router)$")
    ip:     str | None = None
    subnet: str | None = None
    label:  str | None = None


class LinkCreateRequest(BaseModel):
    source:    str
    target:    str
    latency:   int = Field(..., ge=1, le=1000)
    bandwidth: int = Field(..., ge=1, le=1000)


def normalize_link(source, target):
    return tuple(sorted((source, target)))

def get_device(device_id):
    return next((d for d in DEVICES if d["id"] == device_id), None)

def get_pcs():
    return [d for d in DEVICES if d["type"] == "pc"]

def validate_link(source, target):
    if not get_device(source):
        raise HTTPException(status_code=404, detail=f"Unknown device: {source}")
    if not get_device(target):
        raise HTTPException(status_code=404, detail=f"Unknown device: {target}")
    if source == target or not any(
        {link["source"], link["target"]} == {source, target} for link in LINKS
    ):
        raise HTTPException(status_code=404, detail=f"Link {source}-{target} does not exist")

def build_graph():
    graph = nx.Graph()
    for device in DEVICES:
        graph.add_node(device["id"])
    for link in LINKS:
        if normalize_link(link["source"], link["target"]) in FAILED_LINKS:
            continue
        graph.add_edge(link["source"], link["target"], latency=link["latency"], bandwidth=link["bandwidth"])
    return graph

def calculate_link_risk(link):
    latency_score     = min(link["latency"] * 2, 50)
    bandwidth_penalty = max(0, (100 - link["bandwidth"]) * 0.5)
    return round(min(latency_score + bandwidth_penalty, 99), 2)

def route_details(graph, path, risk_by_link=None):
    total_latency = 0
    risk_scores   = []
    for i in range(len(path) - 1):
        edge_data = graph.get_edge_data(path[i], path[i + 1]) or {}
        total_latency += edge_data.get("latency", 0)
        key = normalize_link(path[i], path[i + 1])
        if risk_by_link:
            risk_scores.append(risk_by_link.get(key, 0.0))
        else:
            link_obj = next((l for l in LINKS if normalize_link(l["source"], l["target"]) == key), None)
            risk_scores.append(calculate_link_risk(link_obj) if link_obj else 0.0)
    avg_risk   = round(sum(risk_scores) / len(risk_scores), 2) if risk_scores else 0.0
    route_cost = round(LATENCY_WEIGHT * (total_latency / max(total_latency, 1)) + RISK_WEIGHT * (avg_risk / 100), 4)
    return {"path": path, "total_latency_ms": total_latency, "risk_scores": risk_scores, "average_risk_score": avg_risk, "route_cost": route_cost}

def select_predicted_route(graph, source, target):
    risk_by_link = {}
    for link in LINKS:
        key = normalize_link(link["source"], link["target"])
        risk_by_link[key] = 100.0 if key in FAILED_LINKS else calculate_link_risk(link)
    normal_path = nx.shortest_path(graph, source, target, weight="latency", method="dijkstra")
    normal      = route_details(graph, normal_path, risk_by_link)
    cost_graph  = nx.Graph()
    cost_graph.add_nodes_from(graph.nodes)
    max_lat = max((l["latency"] for l in LINKS), default=1)
    for u, v, data in graph.edges(data=True):
        key  = normalize_link(u, v)
        risk = risk_by_link.get(key, 0.0)
        lat  = data.get("latency", 0)
        cost = LATENCY_WEIGHT * (lat / max_lat) + RISK_WEIGHT * (risk / 100)
        cost_graph.add_edge(u, v, cost=cost)
    predicted_path = nx.shortest_path(cost_graph, source, target, weight="cost", method="dijkstra")
    if predicted_path == normal_path:
        return normal, None
    predicted = route_details(graph, predicted_path, risk_by_link)
    return normal, predicted

def reset_topology():
    DEVICES.clear(); DEVICES.extend(d.copy() for d in BASE_DEVICES)
    LINKS.clear();   LINKS.extend(l.copy() for l in BASE_LINKS)
    FAILED_LINKS.clear()
    return {"message": "Topology reset to default network", "devices": DEVICES.copy(), "links": [l.copy() for l in LINKS]}


@app.get("/topology")
def get_topology():
    return {
        "devices": DEVICES,
        "routers": [d["id"] for d in DEVICES if d["type"] == "router"],
        "pcs": [d["id"] for d in DEVICES if d["type"] == "pc"],
        "switches": [d["id"] for d in DEVICES if d["type"] == "switch"],
        "links": LINKS,
        "failed_links": [list(lk) for lk in sorted(FAILED_LINKS)],
    }

@app.get("/topology/pcs")
def get_pcs_endpoint():
    return {"pcs": get_pcs()}

@app.post("/topology/device")
def add_device(request: DeviceCreateRequest):
    device_id = request.id.strip()
    if not device_id:
        raise HTTPException(status_code=400, detail="Device ID cannot be empty")
    if get_device(device_id):
        return {"message": f"Device {device_id} already exists", "device": get_device(device_id), "already_exists": True}
    new_device = {"id": device_id, "type": request.type, "ip": request.ip, "subnet": request.subnet, "label": request.label or device_id}
    DEVICES.append(new_device)
    return {"message": f"Device {device_id} added", "device": new_device, "already_exists": False}

@app.post("/topology/router")
async def add_router_compat(request: dict):
    name = (request.get("name") or "").strip()
    if not name:
        raise HTTPException(status_code=400, detail="Router name cannot be empty")
    if get_device(name):
        return {"message": f"Router {name} already exists", "router": name, "already_exists": True}
    DEVICES.append({"id": name, "type": "router", "ip": None, "subnet": None, "label": name})
    return {"message": f"Router {name} added", "router": name, "already_exists": False}

@app.post("/topology/link")
def add_link_endpoint(request: LinkCreateRequest):
    if not get_device(request.source):
        raise HTTPException(status_code=404, detail=f"Unknown device: {request.source}")
    if not get_device(request.target):
        raise HTTPException(status_code=404, detail=f"Unknown device: {request.target}")
    if request.source == request.target:
        raise HTTPException(status_code=400, detail="A device cannot connect to itself")
    key = normalize_link(request.source, request.target)
    for link in LINKS:
        if normalize_link(link["source"], link["target"]) == key:
            link["latency"] = request.latency; link["bandwidth"] = request.bandwidth
            return {"message": f"Link {request.source}-{request.target} updated", "link": link.copy(), "updated": True}
    new_link = {"source": request.source, "target": request.target, "latency": request.latency, "bandwidth": request.bandwidth}
    LINKS.append(new_link)
    return {"message": f"Link {request.source}-{request.target} added", "link": new_link, "updated": False}

@app.post("/topology/reset")
def reset_topology_endpoint():
    return reset_topology()

@app.get("/route")
def calculate_single_route(source: str = Query(...), target: str = Query(...)):
    if not get_device(source): raise HTTPException(status_code=404, detail=f"Unknown device: {source}")
    if not get_device(target): raise HTTPException(status_code=404, detail=f"Unknown device: {target}")
    graph = build_graph()
    try:
        path = nx.shortest_path(graph, source, target, weight="latency", method="dijkstra")
        total_latency = nx.shortest_path_length(graph, source, target, weight="latency", method="dijkstra")
        return {"source": source, "target": target, "path": path, "total_latency_ms": total_latency, "algorithm": "Dijkstra", "network_status": "degraded" if FAILED_LINKS else "healthy"}
    except nx.NetworkXNoPath:
        raise HTTPException(status_code=404, detail=f"No route from {source} to {target}")

@app.get("/routes")
def calculate_route_options(source: str = Query(...), target: str = Query(...)):
    src_dev = get_device(source)
    tgt_dev = get_device(target)
    if not src_dev: raise HTTPException(status_code=404, detail=f"Unknown device: {source}")
    if not tgt_dev: raise HTTPException(status_code=404, detail=f"Unknown device: {target}")
    if src_dev["type"] != "pc": raise HTTPException(status_code=400, detail=f"Source must be a PC/Host. '{source}' is a {src_dev['type']}.")
    if tgt_dev["type"] != "pc": raise HTTPException(status_code=400, detail=f"Destination must be a PC/Host. '{target}' is a {tgt_dev['type']}.")
    graph = build_graph()
    try:
        normal, predicted = select_predicted_route(graph, source, target)
    except nx.NetworkXNoPath:
        raise HTTPException(status_code=404, detail=f"No route from {source} to {target}")
    normal_route    = {**normal,    "route_type": "Normal",               "reason": "Lowest total latency among currently available links."}
    predicted_route = {**predicted, "route_type": "Predicted Safer Route","reason": "Lower composite risk-latency cost than the normal route."} if predicted else None
    recovery_route  = {**normal,    "route_type": "Recovery Route",       "reason": "Shortest available route after excluding failed links."} if FAILED_LINKS else None
    selected_route  = recovery_route or predicted_route or normal_route
    return {
        "source": source, "target": target,
        "source_ip": src_dev["ip"], "target_ip": tgt_dev["ip"],
        "route_cost_weights": {"latency": LATENCY_WEIGHT, "risk": RISK_WEIGHT},
        "normal_route": normal_route, "predicted_safer_route": predicted_route,
        "recovery_route": recovery_route, "selected_route": selected_route,
        "failed_links": [list(lk) for lk in sorted(FAILED_LINKS)],
        "network_status": "degraded" if FAILED_LINKS else "healthy",
    }

@app.get("/simulate")
def simulate_packets(source: str = Query(...), target: str = Query(...), packet_count: int = Query(10, ge=1, le=1000), loss_rate: float = Query(0.0, ge=0.0, le=1.0)):
    src_dev = get_device(source); tgt_dev = get_device(target)
    if not src_dev: raise HTTPException(status_code=404, detail=f"Unknown device: {source}")
    if not tgt_dev: raise HTTPException(status_code=404, detail=f"Unknown device: {target}")
    if src_dev["type"] != "pc": raise HTTPException(status_code=400, detail=f"Source must be a PC/Host")
    if tgt_dev["type"] != "pc": raise HTTPException(status_code=400, detail=f"Destination must be a PC/Host")
    graph = build_graph()
    try:
        path          = nx.shortest_path(graph, source, target, weight="latency", method="dijkstra")
        route_latency = nx.shortest_path_length(graph, source, target, weight="latency", method="dijkstra")
    except nx.NetworkXNoPath:
        raise HTTPException(status_code=404, detail=f"No route from {source} to {target}")
    packets = [{"packet_id": pid, "status": "delivered" if random.random() >= loss_rate else "lost", "path": path, "latency_ms": route_latency} for pid in range(1, packet_count + 1)]
    delivered_count = sum(1 for p in packets if p["status"] == "delivered")
    lost_count      = packet_count - delivered_count
    return {"source": source, "target": target, "source_ip": src_dev["ip"], "target_ip": tgt_dev["ip"], "algorithm": "Dijkstra", "path": path, "route_latency_ms": route_latency, "packets_sent": packet_count, "packets_delivered": delivered_count, "packets_lost": lost_count, "packet_loss_percent": round(lost_count / packet_count * 100, 2), "results": packets}

@app.post("/link/fail")
def fail_link(source: str = Query(...), target: str = Query(...)):
    validate_link(source, target)
    link_key = normalize_link(source, target); already_failed = link_key in FAILED_LINKS
    FAILED_LINKS.add(link_key); graph = build_graph()
    return {"message": f"Link {source}-{target} {'was already failed' if already_failed else 'marked as failed'}", "failed_link": list(link_key), "network_status": "degraded", "active_links": graph.number_of_edges(), "failed_links_count": len(FAILED_LINKS)}

@app.post("/link/restore")
def restore_link(source: str = Query(...), target: str = Query(...)):
    validate_link(source, target)
    link_key = normalize_link(source, target); was_failed = link_key in FAILED_LINKS
    FAILED_LINKS.discard(link_key)
    return {"message": f"Link {source}-{target} {'restored' if was_failed else 'was already active'}", "restored_link": list(link_key), "network_status": "degraded" if FAILED_LINKS else "healthy", "active_links": build_graph().number_of_edges(), "failed_links_count": len(FAILED_LINKS)}

@app.get("/failed-links")
def get_failed_links():
    return {"failed_links": [list(lk) for lk in sorted(FAILED_LINKS)], "count": len(FAILED_LINKS)}

@app.get("/risk")
def get_link_risk():
    risk_results = []
    for link in LINKS:
        key = normalize_link(link["source"], link["target"]); is_failed = key in FAILED_LINKS
        score = 100 if is_failed else calculate_link_risk(link)
        level = "Critical" if score >= 75 else "High" if score >= 50 else "Moderate" if score >= 30 else "Low"
        risk_results.append({"source": link["source"], "target": link["target"], "latency_ms": link["latency"], "bandwidth_mbps": link["bandwidth"], "status": "failed" if is_failed else "active", "risk_score": score, "risk_level": level})
    return {"method": "Rule-based risk estimation", "links_analyzed": len(risk_results), "results": risk_results}
