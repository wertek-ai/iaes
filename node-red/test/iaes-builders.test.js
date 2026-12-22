/**
 * The four builder nodes added in 2.1.1: iaes completion, iaes hierarchy,
 * iaes sensor registration and iaes spare part. With them Node-RED builds all
 * eight published types (implementations.json).
 *
 * They share nodes/_builder.js and the rules of iaes-state: built with the SDK,
 * validated with the SDK before sending, the message as given wins over the
 * editor, a required field nobody gave is refused by name, and the editor's
 * lists come from the SDK through an admin endpoint, never from the .html.
 */

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { validate } = require("@iaes/sdk");
const { FROM_EDITOR } = require("../nodes/_builder");

const SCHEMAS = path.join(path.dirname(require.resolve("@iaes/sdk/package.json")), "schemas");
const schemaOf = (eventType) => JSON.parse(fs.readFileSync(
  path.join(SCHEMAS, `${eventType.replace(".", "-").replace(/_/g, "-")}.schema.json`), "utf-8"));

function createMockRED() {
  const types = {};
  const routes = {};
  const permissions = [];
  return {
    nodes: {
      createNode(node, config) {
        node.config = config;
        node._handlers = {};
        node.on = (event, fn) => { node._handlers[event] = fn; };
        node.error = (err) => { (node._errors = node._errors || []).push(err); };
        node.send = (msg) => { (node._sent = node._sent || []).push(msg); };
        node.status = (s) => { node._status = s; };
      },
      registerType(name, constructor) { types[name] = constructor; },
    },
    httpAdmin: { get(route, ...handlers) { routes[route] = handlers; } },
    auth: { needsPermission(p) { permissions.push(p); return function guard(req, res, next) { next(); }; } },
    types, routes, permissions,
  };
}

const RED = createMockRED();
const NODES = {
  "iaes-completion": "maintenance.completion",
  "iaes-hierarchy": "asset.hierarchy",
  "iaes-sensor-registration": "sensor.registration",
  "iaes-spare-part": "maintenance.spare_part_usage",
};
for (const name of Object.keys(NODES)) require(`../nodes/${name}.js`)(RED);

function createNode(type, config) {
  const node = {};
  RED.types[type].call(node, { assetId: "PUMP-001", source: "test", ...config });
  return node;
}

function sendInput(node, msg) {
  const outputs = [];
  const errors = [];
  node._handlers.input(msg, (out) => outputs.push(out), (err) => { if (err) errors.push(err); });
  return { outputs, errors };
}

/** One valid message per node: exactly the schema's required fields. */
const MINIMAL = {
  "iaes-completion": { work_order_id: "WO-1", status: "completed" },
  "iaes-hierarchy": { hierarchy_level: "equipment", relationship_type: "child_of" },
  "iaes-sensor-registration": { sensor_id: "S-1", registration_status: "registered" },
  "iaes-spare-part": { work_order_id: "WO-1", spare_part_id: "P-1", quantity_used: 2 },
};

const T = "2026-12-22T15:00:00Z";

describe("each builder: the minimal event, from the message", () => {
  for (const [type, eventType] of Object.entries(NODES)) {
    it(`${type}: valid, of its type, carrying exactly what the message said`, () => {
      const node = createNode(type, {});
      const { outputs, errors } = sendInput(node, { payload: MINIMAL[type], timestamp: T });
      assert.deepEqual(errors, []);
      assert.equal(outputs.length, 1);
      const event = outputs[0].payload;
      validate(event);
      assert.equal(event.event_type, eventType);
      assert.equal(outputs[0].iaes_event_type, eventType);
      assert.deepEqual(event.data, MINIMAL[type]);
      assert.equal(event.timestamp, T);
      assert.equal(event.asset.asset_id, "PUMP-001");
      assert.equal(node._status.fill, "green");
    });

    it(`${type}: the message's fields can come on msg instead of the payload`, () => {
      const { outputs, errors } = sendInput(createNode(type, {}), { payload: null, ...MINIMAL[type] });
      assert.deepEqual(errors, []);
      assert.deepEqual(outputs[0].payload.data, MINIMAL[type]);
    });
  }
});

describe("the editor's fields cover the schema, no more and no less", () => {
  for (const [type, eventType] of Object.entries(NODES)) {
    it(`${type}: every data field of ${eventType} is reachable, and nothing else`, () => {
      // Read from the declaration the node registered, not from the text of the file.
      const { fields } = RED.types[type].spec;
      assert.deepEqual(fields.map(([field]) => field).sort(),
        Object.keys(schemaOf(eventType).properties.data.properties).sort());
      // Each editor property exists in the .html and in the editor's defaults,
      // and each kind is one the builder knows.
      const html = fs.readFileSync(path.join(__dirname, "..", "nodes", `${type}.html`), "utf-8");
      for (const [field, property, kind] of fields) {
        assert.ok(Object.keys(FROM_EDITOR).includes(kind), `${field}: unknown kind ${kind}`);
        if (kind === "message") {
          assert.equal(property, null, `${field} is carried by the message only`);
          continue;
        }
        assert.ok(html.includes(`id="node-input-${property}"`), `${type}.html has no input for ${property}`);
        assert.match(html, new RegExp(`\\b${property}: \\{ value: "" \\}`), `${type}.html has no default for ${property}`);
      }
    });
  }
});

describe("a required field nobody gave is refused by name, never filled in", () => {
  for (const [type, eventType] of Object.entries(NODES)) {
    for (const field of schemaOf(eventType).properties.data.required) {
      for (const [label, value] of [["absent", undefined], ["null", null]]) {
        it(`${type}: ${field} ${label}: nothing is sent and the error names it`, () => {
          const payload = { ...MINIMAL[type] };
          if (value === undefined) delete payload[field]; else payload[field] = value;
          const node = createNode(type, {});
          const { outputs, errors } = sendInput(node, { payload });
          assert.equal(outputs.length, 0);
          assert.equal(errors.length, 1);
          assert.match(errors[0].message, new RegExp(`${field}`));
          assert.match(errors[0].message, /required/);
          assert.equal(node._status.fill, "red");
        });
      }
    }
  }

  it("iaes-completion: a missing status is not turned into \"completed\" (the SDK's default)", () => {
    const { outputs } = sendInput(createNode("iaes-completion", {}), { payload: { work_order_id: "WO-1" } });
    assert.equal(outputs.length, 0, "a completion nobody reported must not be asserted");
  });
});

describe("the message as given wins over the editor", () => {
  it("a field the message does not carry takes the editor's value", () => {
    const { outputs, errors } = sendInput(createNode("iaes-completion", { workOrderId: "WO-ED", completionStatus: "deferred" }), { payload: {} });
    assert.deepEqual(errors, []);
    assert.deepEqual(outputs[0].payload.data, { work_order_id: "WO-ED", status: "deferred" });
  });

  it("the message's value wins over the editor's", () => {
    const { outputs } = sendInput(createNode("iaes-completion", { workOrderId: "WO-ED", completionStatus: "deferred" }),
      { payload: { status: "cancelled" } });
    assert.equal(outputs[0].payload.data.status, "cancelled");
    assert.equal(outputs[0].payload.data.work_order_id, "WO-ED");
  });

  it("an optional field null in the message is not replaced by the editor's", () => {
    const { outputs, errors } = sendInput(createNode("iaes-hierarchy", { parentAssetId: "LINE-ED" }),
      { payload: { ...MINIMAL["iaes-hierarchy"], parent_asset_id: null } });
    assert.deepEqual(errors, []);
    assert.ok(!("parent_asset_id" in outputs[0].payload.data), "the editor must not fill what the message said");
  });

  it("an empty required field in the message is refused, not replaced by the editor's", () => {
    const { outputs, errors } = sendInput(createNode("iaes-sensor-registration", { registrationStatus: "registered" }),
      { payload: { sensor_id: "S-1", registration_status: "" } });
    assert.equal(outputs.length, 0);
    assert.match(errors[0].message, /invalid/);
  });

  it("an empty plant in the message is not replaced by the editor's", () => {
    const { outputs, errors } = sendInput(createNode("iaes-hierarchy", { plant: "Sabinas" }),
      { payload: MINIMAL["iaes-hierarchy"], plant: "" });
    assert.deepEqual(errors, []);
    assert.notEqual(outputs[0].payload.asset.plant, "Sabinas");
  });

  for (const field of ["asset_id", "source"]) {
    for (const [label, value] of [["null", null], ["undefined", undefined]]) {
      it(`${field} ${label} on msg: refused by name, never the editor's or the SDK's`, () => {
        const { outputs, errors } = sendInput(createNode("iaes-spare-part", {}),
          { payload: MINIMAL["iaes-spare-part"], [field]: value });
        assert.equal(outputs.length, 0);
        assert.match(errors[0].message, new RegExp(`${field}.*required`));
      });
    }
  }

  it("an empty asset_id on msg is never replaced by the editor's: it goes as given, and validation judges it", () => {
    const { outputs, errors } = sendInput(createNode("iaes-spare-part", { assetId: "CONFIGURED" }),
      { payload: MINIMAL["iaes-spare-part"], asset_id: "" });
    // The schema decides whether "" is an asset_id; the node keeps no rule of its own. Either way, never the editor's.
    assert.equal(outputs.length + errors.length, 1, "one outcome: sent, or refused");
    if (outputs.length) assert.equal(outputs[0].payload.asset.asset_id, "");
    else assert.match(errors[0].message, /invalid/);
  });

  it("asset_id in the payload is not read: the error says where it can come from", () => {
    const { outputs, errors } = sendInput(createNode("iaes-spare-part", { assetId: "" }),
      { payload: { ...MINIMAL["iaes-spare-part"], asset_id: "A-1" } });
    assert.equal(outputs.length, 0);
    assert.match(errors[0].message, /asset_id on msg or in the editor \(not in msg\.payload\)/);
  });

  it("a missing data field is told it can come in msg.payload", () => {
    const { errors } = sendInput(createNode("iaes-spare-part", {}), { payload: { work_order_id: "WO-1", spare_part_id: "P-1" } });
    assert.match(errors[0].message, /quantity_used in msg\.payload, on msg or in the editor/);
  });

  it("source_event_id null is omitted, and the chain the message names is kept", () => {
    const chain = "11111111-2222-3333-4444-555555555555";
    const { outputs, errors } = sendInput(createNode("iaes-hierarchy", {}),
      { payload: MINIMAL["iaes-hierarchy"], correlation_id: chain, source_event_id: null });
    assert.deepEqual(errors, []);
    assert.equal(outputs[0].payload.correlation_id, chain);
    assert.ok(!("source_event_id" in outputs[0].payload));
  });

  it("correlation_id null on msg starts a new chain, as in every builder", () => {
    const { outputs, errors } = sendInput(createNode("iaes-hierarchy", {}),
      { payload: MINIMAL["iaes-hierarchy"], correlation_id: null, source_event_id: null });
    assert.deepEqual(errors, []);
    assert.match(outputs[0].payload.correlation_id, /^[0-9a-f-]{36}$/);
    assert.ok(!("source_event_id" in outputs[0].payload));
  });

  it("source left blank in the editor and absent from the message is node_red", () => {
    const { outputs } = sendInput(createNode("iaes-hierarchy", { source: "" }), { payload: MINIMAL["iaes-hierarchy"] });
    assert.equal(outputs[0].payload.source, "node_red");
  });

  it("asset_id, plant and area from the message win too", () => {
    const { outputs } = sendInput(createNode("iaes-spare-part", { plant: "ED" }),
      { payload: MINIMAL["iaes-spare-part"], asset_id: "FROM-MSG", plant: "Sabinas" });
    assert.equal(outputs[0].payload.asset.asset_id, "FROM-MSG");
    assert.equal(outputs[0].payload.asset.plant, "Sabinas");
  });
});

describe("the editor writes numbers, three-state booleans and lists", () => {
  it("a 0 typed in the editor is a value; blank is not set", () => {
    const node = createNode("iaes-completion", { workOrderId: "WO-1", completionStatus: "completed", actualDurationSeconds: "0", sparePartsCount: "" });
    const { outputs, errors } = sendInput(node, { payload: {} });
    assert.deepEqual(errors, []);
    assert.equal(outputs[0].payload.data.actual_duration_seconds, 0);
    assert.ok(!("spare_parts_count" in outputs[0].payload.data));
  });

  it("a number that is not a number is refused by validation, not dropped", () => {
    const node = createNode("iaes-spare-part", { workOrderId: "WO-1", sparePartId: "P-1", quantityUsed: "two" });
    const { outputs, errors } = sendInput(node, { payload: {} });
    assert.equal(outputs.length, 0);
    assert.match(errors[0].message, /invalid/);
  });

  for (const [raw, want] of [["true", true], ["false", false]]) {
    it(`is_active "${raw}" in the editor is ${want}: "false" is an assertion`, () => {
      const { outputs } = sendInput(createNode("iaes-hierarchy", { isActive: raw }), { payload: MINIMAL["iaes-hierarchy"] });
      assert.equal(outputs[0].payload.data.is_active, want);
    });
  }

  it("is_active left (not set) in the editor is omitted", () => {
    const { outputs } = sendInput(createNode("iaes-hierarchy", { isActive: "" }), { payload: MINIMAL["iaes-hierarchy"] });
    assert.ok(!("is_active" in outputs[0].payload.data));
  });

  it("failure_confirmed false from the message is kept", () => {
    const { outputs } = sendInput(createNode("iaes-completion", {}),
      { payload: { ...MINIMAL["iaes-completion"], failure_confirmed: false } });
    assert.equal(outputs[0].payload.data.failure_confirmed, false);
  });

  it("measurement capabilities are a comma-separated list in the editor", () => {
    const { outputs, errors } = sendInput(createNode("iaes-sensor-registration", { measurementCapabilities: "vibration_velocity, temperature ," }),
      { payload: MINIMAL["iaes-sensor-registration"] });
    assert.deepEqual(errors, []);
    assert.deepEqual(outputs[0].payload.data.measurement_capabilities, ["vibration_velocity", "temperature"]);
  });

  it("iso_14224 is carried from the message only", () => {
    const iso = { equipment_class: "PU" };
    const { outputs, errors } = sendInput(createNode("iaes-completion", {}),
      { payload: { ...MINIMAL["iaes-completion"], iso_14224: iso } });
    assert.deepEqual(errors, []);
    assert.deepEqual(outputs[0].payload.data.iso_14224, iso);
  });
});

describe("the schema's rules are enforced by validation, not by a copy in the node", () => {
  for (const [type, field, value] of [
    ["iaes-completion", "status", "done"],
    ["iaes-hierarchy", "hierarchy_level", "line"],
    ["iaes-hierarchy", "relationship_type", "owns"],
    ["iaes-sensor-registration", "registration_status", "installed"],
    ["iaes-completion", "checklist_completion_pct", 120],
    ["iaes-spare-part", "unit_cost", -1],
    ["iaes-sensor-registration", "measurement_capabilities", "vibration_velocity"],
  ]) {
    it(`${type}: ${field} ${JSON.stringify(value)} is not sent`, () => {
      const node = createNode(type, {});
      const { outputs, errors } = sendInput(node, { payload: { ...MINIMAL[type], [field]: value } });
      assert.equal(outputs.length, 0);
      assert.match(errors[0].message, /invalid/);
      assert.equal(node._status.fill, "red");
    });
  }
});

describe("the time of the event", () => {
  it("milliseconds since the epoch are read as a time", () => {
    const ms = Date.parse(T);
    const { outputs } = sendInput(createNode("iaes-hierarchy", {}), { payload: MINIMAL["iaes-hierarchy"], timestamp: ms });
    assert.equal(Date.parse(outputs[0].payload.timestamp), ms);
  });

  it("payload.timestamp is read too", () => {
    const { outputs } = sendInput(createNode("iaes-hierarchy", {}), { payload: { ...MINIMAL["iaes-hierarchy"], timestamp: T } });
    assert.equal(outputs[0].payload.timestamp, T);
    assert.ok(!("timestamp" in outputs[0].payload.data), "the timestamp is an envelope field");
  });

  it("left out, the time of sending", () => {
    const before = Date.now();
    const { outputs } = sendInput(createNode("iaes-hierarchy", {}), { payload: MINIMAL["iaes-hierarchy"] });
    assert.ok(Date.parse(outputs[0].payload.timestamp) >= before - 1000);
  });

  for (const [label, value] of [["an object", { at: "15:00" }], ["NaN", NaN], ["an invalid Date", new Date("x")], ["false", false]]) {
    it(`${label} is refused, never replaced by "now"`, () => {
      const { outputs, errors } = sendInput(createNode("iaes-hierarchy", {}), { payload: MINIMAL["iaes-hierarchy"], timestamp: value });
      assert.equal(outputs.length, 0);
      assert.match(errors[0].message, /msg\.timestamp/);
    });
  }
});

describe("a chain of events keeps one correlation_id", () => {
  for (const type of Object.keys(NODES)) {
    it(`${type} carries the chain forward`, () => {
      const chain = "3f2504e0-4f89-11d3-9a0c-0305e82c3303";
      const parent = "9b2e7c1a-2f4e-4c3b-8d1e-5a6f7b8c9d0e";
      const { outputs } = sendInput(createNode(type, {}), { payload: MINIMAL[type], correlation_id: chain, source_event_id: parent });
      assert.equal(outputs[0].payload.correlation_id, chain);
      assert.equal(outputs[0].payload.source_event_id, parent);
    });
  }
});

describe("the editor's lists come from the SDK, which takes them from the schema", () => {
  for (const [type, eventType] of Object.entries(NODES)) {
    const route = RED.routes[`/${type}/vocabulary`];
    const served = () => {
      let body;
      route[route.length - 1]({}, { json(b) { body = b; } });
      return body;
    };

    it(`${type}: the endpoint is behind a read permission`, () => {
      assert.ok(route, "the vocabulary endpoint is registered");
      assert.ok(RED.permissions.includes(`${type}.read`));
    });

    it(`${type}: every list is exactly the schema's`, () => {
      const want = {};
      for (const [field, def] of Object.entries(schemaOf(eventType).properties.data.properties)) {
        if (def.enum) want[field] = def.enum.filter((v) => v !== null);
      }
      assert.deepEqual(served(), want);
    });

    it(`${type}: the .html writes none of them`, () => {
      const html = fs.readFileSync(path.join(__dirname, "..", "nodes", `${type}.html`), "utf-8");
      // The select of every listed field is empty in the markup: the script fills it from the endpoint.
      for (const [field, property] of RED.types[type].spec.fields) {
        if (!(field in served())) continue;
        const m = html.match(new RegExp(`<select id="node-input-${property}">([\\s\\S]*?)</select>`));
        assert.ok(m, `${type}.html has no select for ${field}`);
        assert.equal(m[1].trim(), "", `${type}.html writes options for ${field}; they must come from the endpoint`);
      }
      // The editor (its script and its form), not the help, which may name a field such as <code>plant</code>.
      const editor = html.replace(/<script type="text\/html" data-help-name=[\s\S]*?<\/script>/, "");
      assert.ok(editor.length < html.length, "the help block was not found");
      for (const v of Object.values(served()).flat()) {
        for (const written of [`"${v}"`, `'${v}'`, `\`${v}\``, `>${v}<`]) {
          assert.ok(!editor.includes(written), `${type}.html writes ${written}; the list must come from the endpoint`);
        }
        assert.ok(!new RegExp(`value\\s*=\\s*${v}\\b`, "i").test(editor), `${type}.html writes value=${v}`);
      }
    });
  }
});

describe("_builder.js is not a node", () => {
  it("package.json registers every iaes-*.js and nothing else", () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "package.json"), "utf-8"));
    const files = fs.readdirSync(path.join(__dirname, "..", "nodes")).filter((f) => /^iaes-.*\.js$/.test(f));
    assert.deepEqual(Object.values(pkg["node-red"].nodes).map((p) => path.basename(p)).sort(), files.sort());
  });
});
