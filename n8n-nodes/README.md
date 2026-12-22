<p align="center">
  <a href="https://iaes.dev">
    <img src="../assets/iaes-logo.svg" alt="IAES" width="64" height="64">
  </a>
</p>

# n8n-nodes-iaes

IAES Industrial Asset Event Standard nodes for [n8n](https://n8n.io) — emit, validate, and track lifecycle of industrial asset events.

## Part of IAES

The standard ships as four packages that version together. **The first two
numbers of a package version are the specification it implements** — `2.1.x`
implements IAES 2.1.

| Runtime | Package | Install |
|---|---|---|
| TypeScript / JavaScript | `@iaes/sdk` | `npm install @iaes/sdk` |
| Python | `iaes` | `pip install iaes` |
| Node-RED | `node-red-contrib-iaes` | `npm install node-red-contrib-iaes` |
| n8n | `n8n-nodes-iaes` | `npm install n8n-nodes-iaes` |

Specification, JSON Schemas and governance: **[iaes.dev](https://iaes.dev)**.

## Nodes

### IAES Emit

Create IAES 2.1 events with a visual form, for all eight published types:

- **Asset Health** — AI diagnosis, severity, condition trend, ISO 13374 status
- **Asset Hierarchy** — where an asset sits (organization, plant, area, equipment) and how it relates to another asset
  (2.1.1). **Is Active** has three states: left unspecified, the field is omitted
- **Asset Measurement** — sensor readings (vibration, temperature, current, etc.)
- **Asset State (Up / Down)** — the asset went up or down (IAES 2.1). **Timestamp is required** and is the instant of
  the transition, usually an expression over the incoming item (`{{ $json.changed_at }}`); the node never uses the
  time of execution, which would give a valid event with a wrong down interval. A down state requires Down Kind. The
  event is validated against the schema before it is emitted, and carries no `content_hash`.
- **Work Order Intent** — maintenance work order creation intent
- **Maintenance Completion** — work order completion acknowledgment
- **Sensor Registration** — sensor discovery and lifecycle
- **Spare Part Usage** — parts consumed during maintenance

### IAES Validate

Validate incoming JSON against the IAES spec. Two outputs:

- **Valid** — events that pass envelope + schema validation
- **Invalid** — events that fail, with detailed error messages

Supports strict mode for event-type-specific field validation.

### IAES Lifecycle

Incident state machine that tracks onset → escalation → recovery:

- **Output 1 (Onset/Escalation)** — new incidents or severity increases
- **Output 2 (Recovery)** — incident resolved after N consecutive OK readings
- **Output 3 (Suppressed)** — same-severity readings (optional output)

Uses `correlation_id` for incident tracking. State persists across executions via n8n workflow static data.

## Installation

In n8n, go to **Settings → Community Nodes** and install:

```
n8n-nodes-iaes
```

Or via npm:

```bash
npm install n8n-nodes-iaes
```

## Credentials

Configure **IAES API** credentials with:

- **HTTP** — endpoint URL + API key (for REST ingest)
- **MQTT** — broker URL + credentials (for MQTT publish)

## Example Workflows

### PLC → MQTT → n8n → IAES (Quickstart)

Most integrators start here: **"Where does my PLC fit?"**

```
┌─────────┐  MQTT   ┌──────────────┐        ┌───────────┐        ┌──────────┐
│  PLC /  │───────→│ MQTT Trigger │──────→│ IAES Emit │──────→│ HTTP Req │
│  SCADA  │ topic:  │ (n8n built-in)│  JSON  │ (this pkg)│  POST  │ your API │
└─────────┘ plc/    └──────────────┘        └───────────┘        └──────────┘
            data
```

Your PLC publishes raw readings to an MQTT topic. n8n picks them up and wraps them in a standards-compliant IAES envelope:

```
MQTT topic: site-01/plc/compressor-04/vibration
Payload:    { "value": 4.2, "unit": "mm/s" }
```

In the **IAES Emit** node, map the PLC fields:

| IAES Emit Field | n8n Expression |
|-----------------|----------------|
| Event Type | `asset.measurement` |
| Asset ID | `={{ $json.topic.split('/')[2] }}` — e.g. `compressor-04` |
| Source | `plc.site-01` |
| Measurement Type | `vibration_velocity` |
| Value | `={{ $json.message.value }}` — e.g. `4.2` |
| Unit | `={{ $json.message.unit }}` — e.g. `mm/s` |

The output is a full IAES 2.1 envelope ready for any IAES-compatible receiver.

> **Works with:** Allen-Bradley, Siemens S7 (via MQTT gateway), Modbus TCP (via Node-RED bridge), OPC-UA publishers, any device that can write to MQTT.

### Predictive Maintenance Pipeline

```
Webhook → IAES Validate → IAES Lifecycle → IF Onset → IAES Emit (Work Order Intent)
```

### Energy Anomaly Detection

```
Schedule → HTTP Request (meter API) → IAES Emit (Health) → IAES Lifecycle → Slack Alert
```

### Multi-CMMS Fan-out

```
MQTT Trigger → IAES Validate → IAES Lifecycle → Switch (severity)
  → high/critical: SAP PM + Email
  → medium: MaintainX
  → low: Log only
```

## Links

- [IAES Spec](https://iaes.dev)
- [Python SDK](https://pypi.org/project/iaes/)
- [TypeScript SDK](https://www.npmjs.com/package/@iaes/sdk)
- [Node-RED nodes](https://www.npmjs.com/package/node-red-contrib-iaes)

## License

MIT (`LICENSE`), from 2.1.0; 2.0.2 and earlier were published under CC BY 4.0. The IAES specification itself is CC BY 4.0; [LICENSING.md](https://github.com/wertek-ai/iaes/blob/main/LICENSING.md) says which licence applies to each file of the repository. The name IAES and its logo are not licensed under MIT or CC BY 4.0.

Maintained by Wertek AI.
