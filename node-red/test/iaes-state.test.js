/**
 * iaes-state: builds asset.state (IAES 2.1) with the SDK and validates it with
 * the SDK before sending. The node keeps no copy of the type's rules, and the
 * editor's lists come from the SDK through an admin endpoint, never from the
 * .html.
 *
 * The timestamp is the fact for this type (IAES_SPEC.md, asset.state, rule 2):
 * a missing one is an error and nothing is sent, never "now".
 */

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { validate } = require("@iaes/sdk");

const SCHEMA = JSON.parse(fs.readFileSync(
  path.join(path.dirname(require.resolve("@iaes/sdk/package.json")), "schemas", "asset-state.schema.json"), "utf-8"));
const HTML = fs.readFileSync(path.join(__dirname, "..", "nodes", "iaes-state.html"), "utf-8");

// --- Mock RED, with the admin API the node registers its vocabulary on ---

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
require("../nodes/iaes-state.js")(RED);

function createNode(config) {
  const node = {};
  RED.types["iaes-state"].call(node, { assetId: "PUMP-001", source: "test", ...config });
  return node;
}

function sendInput(node, msg) {
  const outputs = [];
  const errors = [];
  node._handlers.input(msg, (out) => outputs.push(out), (err) => { if (err) errors.push(err); });
  return { outputs, errors };
}

const T = "2026-10-07T06:10:00Z";

describe("iaes-state builds asset.state with the SDK", () => {
  it("an up event: valid, no content_hash, the timestamp is the one given", () => {
    const { outputs, errors } = sendInput(createNode({}), { payload: "up", timestamp: T });
    assert.deepEqual(errors, []);
    assert.equal(outputs.length, 1);
    const event = outputs[0].payload;
    validate(event);
    assert.equal(event.event_type, "asset.state");
    assert.ok(!("content_hash" in event), "asset.state carries no content_hash");
    assert.equal(event.timestamp, T);
    assert.deepEqual(event.data, { state: "up" });
    assert.equal(outputs[0].iaes_event_type, "asset.state");
  });

  it("a down event with its kind and a published cause", () => {
    const { outputs, errors } = sendInput(createNode({}), {
      payload: { state: "down", down_kind: "unplanned", down_cause: "other_unplanned", detail: "trip" },
      timestamp: T,
    });
    assert.deepEqual(errors, []);
    validate(outputs[0].payload);
    assert.deepEqual(outputs[0].payload.data,
      { state: "down", down_kind: "unplanned", down_cause: "other_unplanned", detail: "trip" });
  });

  it("a number is milliseconds since the epoch, as Date.now() and the inject node give", () => {
    const ms = Date.parse(T);
    const { outputs } = sendInput(createNode({}), { payload: "up", timestamp: ms });
    assert.equal(Date.parse(outputs[0].payload.timestamp), ms);
  });

  it("payload.timestamp is read too", () => {
    const { outputs } = sendInput(createNode({}), { payload: { state: "up", timestamp: T } });
    assert.equal(outputs[0].payload.timestamp, T);
  });

  it("the message wins over the editor", () => {
    const { outputs } = sendInput(createNode({ assetId: "CONFIGURED" }), { payload: "up", timestamp: T, asset_id: "FROM-MSG" });
    assert.equal(outputs[0].payload.asset.asset_id, "FROM-MSG");
  });
});

describe("a field the message carries is not replaced by the editor, even null or empty", () => {
  // The editor says "planned"; the message says nothing usable about the kind.
  // Filling it in would assert a planned stop nobody reported.
  for (const [label, value] of [["null", null], ["empty", ""]]) {
    it(`down_kind ${label} in the message: not sent, and never "planned" from the editor`, () => {
      const { outputs, errors } = sendInput(createNode({ downKind: "planned" }), {
        payload: { state: "down", down_kind: value }, timestamp: T,
      });
      assert.equal(outputs.length, 0, "the editor's kind must not fill a kind the message gave");
      assert.match(errors[0].message, /invalid/);
    });
  }

  it("down_kind null on msg (not in the payload) counts as given too", () => {
    const { outputs } = sendInput(createNode({ downKind: "planned" }), { payload: "down", down_kind: null, timestamp: T });
    assert.equal(outputs.length, 0);
  });

  it("an empty down_kind on an up event is refused, not dropped", () => {
    const { outputs, errors } = sendInput(createNode({}), { payload: { state: "up", down_kind: "" }, timestamp: T });
    assert.equal(outputs.length, 0);
    assert.match(errors[0].message, /invalid/);
  });

  it("an empty state in the message is refused, not replaced by the editor's", () => {
    const { outputs } = sendInput(createNode({ state: "up" }), { payload: { state: "" }, timestamp: T });
    assert.equal(outputs.length, 0);
  });

  it("previous_state null in the message: the editor's previous state is not used", () => {
    const { outputs, errors } = sendInput(createNode({ previousState: "down" }), {
      payload: { state: "up", previous_state: null }, timestamp: T,
    });
    assert.deepEqual(errors, []);
    assert.notEqual(outputs[0].payload.data.previous_state, "down");
  });

  it("a field the message does not carry still takes the editor's value", () => {
    const { outputs, errors } = sendInput(createNode({ downKind: "planned" }), { payload: "down", timestamp: T });
    assert.deepEqual(errors, []);
    assert.equal(outputs[0].payload.data.down_kind, "planned");
  });
});

describe("the timestamp is the fact: without it nothing is sent", () => {
  for (const [label, msg] of [
    ["absent", { payload: "down" }],
    ["empty", { payload: "down", timestamp: "" }],
    ["null", { payload: "down", timestamp: null }],
    ["blank", { payload: "down", timestamp: "   " }],
    // Falsy or unusable values the SDK's builder would turn into "now".
    ["false", { payload: { state: "down", timestamp: false } }],
    ["NaN", { payload: "down", timestamp: NaN }],
    ["an invalid Date", { payload: "down", timestamp: new Date("not a date") }],
    ["an object", { payload: "down", timestamp: { at: "06:10" } }],
  ]) {
    it(`${label}: an error that names msg.timestamp, and no output`, () => {
      const node = createNode({ downKind: "unplanned" });
      const { outputs, errors } = sendInput(node, msg);
      assert.equal(outputs.length, 0, "nothing may be sent");
      assert.equal(errors.length, 1);
      assert.match(errors[0].message, /msg\.timestamp/);
      assert.equal(node._status.fill, "red");
    });
  }
});

describe("the schema's rules are enforced by validation, not by a copy in the node", () => {
  it("down without down_kind is not sent", () => {
    const { outputs, errors } = sendInput(createNode({}), { payload: "down", timestamp: T });
    assert.equal(outputs.length, 0);
    assert.match(errors[0].message, /invalid/);
  });

  it("up carrying a down_kind from the message is not sent", () => {
    const { outputs, errors } = sendInput(createNode({}), { payload: { state: "up", down_kind: "planned" }, timestamp: T });
    assert.equal(outputs.length, 0);
    assert.match(errors[0].message, /invalid/);
  });

  it("a published cause that disagrees with its kind is not sent", () => {
    const { outputs } = sendInput(createNode({}), {
      payload: { state: "down", down_kind: "planned", down_cause: "corrective_maintenance" }, timestamp: T,
    });
    assert.equal(outputs.length, 0);
  });

  it("a state outside the catalogue is not sent", () => {
    const { outputs } = sendInput(createNode({}), { payload: "stopped", timestamp: T });
    assert.equal(outputs.length, 0);
  });

  it("an unpublished down_cause is valid: the field is open", () => {
    const { outputs, errors } = sendInput(createNode({}), {
      payload: { state: "down", down_kind: "unplanned", down_cause: "flooding" }, timestamp: T,
    });
    assert.deepEqual(errors, []);
    assert.equal(outputs[0].payload.data.down_cause, "flooding");
  });
});

describe("the editor's When down / When up values apply to that state only", () => {
  const node = () => createNode({ downKind: "unplanned", downCause: "other_unplanned", upMode: "running" });

  it("a down event takes the down defaults and not the up mode", () => {
    const { outputs, errors } = sendInput(node(), { payload: "down", timestamp: T });
    assert.deepEqual(errors, []);
    assert.deepEqual(outputs[0].payload.data, { state: "down", down_kind: "unplanned", down_cause: "other_unplanned" });
  });

  it("an up event takes the up mode and none of the down defaults", () => {
    const { outputs, errors } = sendInput(node(), { payload: "up", timestamp: T });
    assert.deepEqual(errors, []);
    assert.deepEqual(outputs[0].payload.data, { state: "up", up_mode: "running" });
  });
});

describe("the editor's lists come from the SDK, which takes them from the schema", () => {
  const route = RED.routes["/iaes-state/vocabulary"];

  function served() {
    let body;
    const handler = route[route.length - 1];
    handler({}, { json(b) { body = b; } });
    return body;
  }

  it("the endpoint is behind a read permission", () => {
    assert.ok(route, "the vocabulary endpoint is registered");
    assert.ok(RED.permissions.includes("iaes-state.read"));
  });

  it("every list is exactly the schema's: a value the schema does not carry is not offered", () => {
    const data = SCHEMA.properties.data.properties;
    const enumOf = (f) => data[f].enum.filter((v) => v !== null);
    assert.deepEqual(served(), {
      state: enumOf("state"),
      down_kind: enumOf("down_kind"),
      previous_state: enumOf("previous_state"),
      down_cause: data.down_cause.examples,
      up_mode: data.up_mode.examples,
    });
  });

  it("the .html writes none of them", () => {
    // In the markup: every <select> and <datalist> is empty, and the only
    // <option> is the bare template the script fills from the endpoint. This
    // holds whatever the spelling, e.g. `<option value=planned>`.
    for (const m of HTML.matchAll(/<(select|datalist)\b[^>]*>([\s\S]*?)<\/\1>/gi)) {
      assert.equal(m[2].trim(), "", `iaes-state.html writes inside ${m[0].slice(0, 40)}…; the list must come from the endpoint`);
    }
    for (const m of HTML.matchAll(/<option\b([^>]*)>([^<]*)/gi)) {
      assert.equal(m[1].trim() + m[2].trim(), "", `iaes-state.html writes ${m[0]}; the list must come from the endpoint`);
    }
    // In the script: no value as a literal, quoted or as an unquoted attribute.
    const values = Object.values(served()).flat();
    for (const v of values) {
      for (const written of [`"${v}"`, `'${v}'`, `\`${v}\``]) {
        assert.ok(!HTML.includes(written), `iaes-state.html writes ${written}; the list must come from the endpoint`);
      }
      assert.ok(!new RegExp(`value\\s*=\\s*${v}\\b`, "i").test(HTML), `iaes-state.html writes value=${v}`);
    }
  });
});
