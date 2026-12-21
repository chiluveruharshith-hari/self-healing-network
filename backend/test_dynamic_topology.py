import pytest
from fastapi.testclient import TestClient
from main import app

client = TestClient(app)

@pytest.fixture(autouse=True)
def reset_network():
    client.post("/topology/reset")
    yield
    client.post("/topology/reset")

def test_default_topology():
    response = client.get("/topology")
    assert response.status_code == 200
    assert len(response.json()["devices"]) == 9
    assert len(response.json()["links"]) == 9

def test_add_device():
    response = client.post("/topology/device", json={
        "id": "PC4",
        "type": "pc"
    })
    assert response.status_code == 200
    assert response.json()["device"]["id"] == "PC4"

def test_add_link():
    client.post("/topology/device", json={
        "id": "PC4",
        "type": "pc"
    })
    response = client.post("/topology/link", json={
        "source": "PC4",
        "target": "SW1",
        "latency": 2,
        "bandwidth": 100
    })
    assert response.status_code == 200

def test_shortest_route():
    response = client.get("/route?source=PC1&target=PC2")
    assert response.status_code == 200
    assert response.json()["total_latency_ms"] == 16

def test_link_failure():
    response = client.post("/link/fail?source=R1&target=R2")
    assert response.status_code == 200
    assert response.json()["network_status"] == "degraded"

def test_automatic_recovery():
    client.post("/link/fail?source=R1&target=R2")
    response = client.get("/route?source=PC1&target=PC2")
    assert response.status_code == 200
    assert "R3" in response.json()["path"]
    assert response.json()["total_latency_ms"] == 26

def test_link_restore():
    client.post("/link/fail?source=R1&target=R2")
    response = client.post("/link/restore?source=R1&target=R2")
    assert response.status_code == 200
    assert response.json()["network_status"] == "healthy"

def test_packet_simulation():
    response = client.get("/simulate?source=PC1&target=PC2&packet_count=10&loss_rate=0")
    assert response.status_code == 200
    assert response.json()["packets_delivered"] == 10
    assert response.json()["packets_lost"] == 0

def test_risk_analysis():
    response = client.get("/risk")
    assert response.status_code == 200
    assert response.json()["links_analyzed"] == 9

def test_invalid_device():
    response = client.get("/route?source=INVALID&target=PC2")
    assert response.status_code == 404