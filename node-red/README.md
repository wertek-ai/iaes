<p align="center">
  <a href="https://iaes.dev">
    <img src="../assets/iaes-logo.svg" alt="IAES" width="64" height="64">
  </a>
</p>

# node-red-contrib-iaes

> IAES Industrial Asset Event Standard nodes for Node-RED.

Create, validate, route, and bridge Sparkplug B industrial asset events — no code required.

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

## Install

In your Node-RED directory:

```bash
npm install node-red-contrib-iaes
```

Or via the Node-RED palette manager: search for `node-red-contrib-iaes`.

## Nodes

| Node | Purpose |
|------|---------|
| **iaes measurement** | Create `asset.measurement` events (vibration, temperature, pressure, power factor, THD...) |
| **iaes health** | Create `asset.health` events (AI diagnosis, health index, fault classification, RUL) |
| **iaes work order** | Create `maintenance.work_order_intent` events |
| **iaes state** | Create `asset.state` events (IAES 2.1): the asset went up or down. `msg.timestamp` is required |
| **iaes completion** | Create `maintenance.completion` events: the work on a work order ended, and how (2.1.1) |
| **iaes hierarchy** | Create `asset.hierarchy` events: where an asset sits and what it relates to (2.1.1) |
| **iaes sensor registration** | Create `sensor.registration` events: a step in a sensor's life (2.1.1) |
| **iaes spare part** | Create `maintenance.spare_part_usage` events: parts consumed on a work order (2.1.1) |
| **iaes validate** | Validate an IAES envelope: required fields, formats, and the required `data` fields per event type |
| **iaes sparkplug** | Bridge Sparkplug B metrics to IAES events (Ignition, Cirrus Link, DXM) |
| **iaes publish** | POST IAES events to any IAES-compatible HTTP endpoint (batching, auth) |
| **iaes route** | Route IAES events by `event_type` to 8 typed outputs |

## Usage

### Sensor to IAES measurement

```
[inject] --> [iaes measurement] --> [mqtt out]
```

Configure the **iaes measurement** node with asset_id, measurement_type, and unit. The node reads `msg.payload` as the value and outputs a complete IAES envelope.

### Dynamic values from msg

All nodes accept values from `msg` properties. Leave a field empty in the config and set it via `msg`:

- `msg.payload` — the measurement value (number)
- `msg.asset_id` — override asset ID
- `msg.source` — override source identifier
- `msg.measurement_type` — override measurement type
- `msg.unit` — override unit

### Up / down transitions

```
[mqtt in: run signal] --> [function: on change] --> [iaes state] --> [mqtt out]
```

Send one message per **transition**, not one per reading. `msg.payload` is the state (`"up"` / `"down"`) or an object
with the `data` fields (`down_kind`, `down_cause`, `up_mode`, `previous_state`, `detail`, `work_order_id`, `reason`).

`msg.timestamp` is **required**: the instant the asset stopped or started (RFC 3339 string, `Date`, or milliseconds
since the epoch). For this type the timestamp is the fact a consumer computes a down interval from, so the node never
fills it with the time of sending: without it, it sends nothing and raises an error.

A field the message carries goes to the event as given, even `null` or empty: the editor's values fill only the
fields the message does not carry. A `down_kind: null` is therefore refused, never turned into the editor's kind.

The event is validated against the published schema before it leaves (a down state must say whether it was planned,
an up state carries no down fields), and it carries no `content_hash`. The editor's lists come from the SDK.

### Completions, hierarchy, sensors and spare parts (2.1.1)

```
[cmms webhook] --> [iaes completion] --> [iaes publish]
               \-> [iaes spare part] --/
```

**iaes completion**, **iaes hierarchy**, **iaes sensor registration** and **iaes spare part** follow the rules of
**iaes state**. `msg.payload` is an object with the type's `data` fields; each can also come as a property of `msg`.
A field the message carries is what the message says, and the editor never replaces it: an empty value goes to the
event as given and validation judges it; `null` means "not given", so an optional field is left out and a required
one is refused. The same holds for `asset_id`, `source`, `asset_name`, `plant` and `area` on `msg` (never in
`payload`). Only a field the message does not carry takes the editor's value, and a blank in the editor means "not
set", except **Source**, which is then `node_red`. `correlation_id` and `source_event_id` come from `msg` only; a
`correlation_id` absent or `null` starts a new chain, and a `source_event_id` absent or `null` is omitted. A required field nobody gave is refused by name: a completion without a `status` is
not sent, never sent as `completed`. In the editor, numbers keep 0 as a value,
**Failure confirmed** and **Active** have three states, and **Measures** is a comma-separated list.

`msg.timestamp` is optional here: when the event happened, as for **iaes state**; left out, the time of sending. The
event is validated against the published schema before it leaves, and the editor's lists come from the SDK.

### Validate incoming events

```
[mqtt in] --> [iaes validate] --> [function]
                |
                +--> [debug] (invalid events)
```

The **iaes validate** node has two outputs: valid events on output 1, invalid
events on output 2. Every problem found is listed in `msg.iaes_errors`, and the
first one in `msg.iaes_error`.

### Sparkplug B to IAES bridge

```
[mqtt in: spBv1.0/+/DDATA/+/+] --> [iaes sparkplug] --> [mqtt out: iaes/events]
                                         |
                                         +--> [debug] (errors/skipped)
```

The **iaes sparkplug** node decodes Sparkplug B protobuf payloads and converts each numeric metric into an IAES `asset.measurement` event. It auto-detects measurement types from metric names and maps the Sparkplug device ID to the IAES asset ID.

**Compatible with:** Ignition (Inductive Automation), Cirrus Link, Banner DXM (Sparkplug mode), Eclipse Tahu, any Sparkplug B 3.0 gateway.

**Protobuf support:** Install `sparkplug-payload` in your Node-RED directory for native protobuf decoding. JSON payloads work out of the box.

```bash
cd ~/.node-red && npm install sparkplug-payload
```

## Examples

### Vibration monitoring

```
[Modbus read] --> [function: extract value] --> [iaes measurement] --> [mqtt out]
```

### Power quality (ION 8650)

```
[Modbus TCP] --> [iaes measurement (power_factor)] --> [mqtt out]
[Modbus TCP] --> [iaes measurement (thd_voltage)]  --> [mqtt out]
```

### AI health diagnosis pipeline

```
[mqtt in] --> [iaes validate] --> [function: run model] --> [iaes health] --> [mqtt out]
```

### Publish events to a remote IAES endpoint

```
[iaes measurement] --> [iaes publish]
                            |
                            +--> [debug] (errors)
```

Configure the **iaes publish** node with the base URL of your IAES-compatible
server and an API key. The node appends **`/iaes/ingest`** (configurable) and sends
the key as **`X-API-Key`** — the key needs the `iaes.ingest` scope. Set
**Batch Size** > 1 to buffer events and send them as a single HTTP POST, up to the
server limit of 100.

If the server refuses events for arriving faster than the asset's registered
cadence, the node reports that as backpressure (yellow status, `cadence_dropped`)
rather than as an error. Rate limiting is enforced by the server, never by the node.

### Route events by type

```
[mqtt in] --> [iaes route] --1--> [function: process measurement]
                           --2--> [function: process health]
                           --3--> [function: process work order]
                           --4--> [function: process completion]
                           --5--> [function: process hierarchy]
                           --6--> [function: process sensor]
                           --7--> [debug] (spare parts + unknown)
                           --8--> [function: process state]
```

The **iaes route** node reads `event_type` from the IAES envelope and sends the message to the corresponding output. Output 7 receives `maintenance.spare_part_usage` and any unrecognized event types. Output 8 receives `asset.state` (IAES 2.1): it was added after the other seven, so a flow wired before 2.1 keeps every wire where it was.

## Links

- [IAES Specification](https://iaes.dev)
- [Python SDK](https://pypi.org/project/iaes/) — `pip install iaes`
- [TypeScript SDK](https://www.npmjs.com/package/@iaes/sdk) — `npm install @iaes/sdk`
- [GitHub](https://github.com/wertek-ai/iaes)

## License

MIT (`LICENSE`), from 2.1.0; 2.0.2 and earlier were published under CC BY 4.0. The IAES specification itself is CC BY 4.0; [LICENSING.md](https://github.com/wertek-ai/iaes/blob/main/LICENSING.md) says which licence applies to each file of the repository. The name IAES and its logo are not licensed under MIT or CC BY 4.0.

Maintained by Wertek AI.
