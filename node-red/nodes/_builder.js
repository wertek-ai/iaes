/**
 * What the four builder nodes added in 2.1.1 share (iaes completion, iaes
 * hierarchy, iaes sensor registration, iaes spare part). Not a node: Node-RED
 * loads only the files package.json names, and this name has no `iaes-` prefix.
 *
 * The rules are those of iaes-state, the first node written this way:
 *
 * - The event is built with the SDK's model and validated with the SDK's
 *   validate() before it leaves. The node keeps no copy of the type's rules.
 * - A field the message carries is what the message says, and the editor never
 *   replaces it: a `data` field from the payload first, then msg; an envelope
 *   field (asset_id, source, asset_name, plant, area) from msg. Only a field the
 *   message does not carry takes the editor's value, and a blank in the editor
 *   means "not set". "" goes to the event as given, and validation judges it;
 *   null means "not given" and the field is omitted (the SDK drops nulls), so
 *   an optional null is left out and a required null is refused. Two
 *   exceptions, both as in every other builder: correlation_id, absent or null,
 *   starts a new chain (source_event_id, absent or null, is simply omitted; both
 *   are read from msg only); and a Source left blank in the editor is "node_red".
 * - A required field nobody gave (data or envelope) is refused here, by name,
 *   instead of being left to the SDK, which would fill some of them in:
 *   MaintenanceCompletion fills a missing status with "completed", which would
 *   assert a completion nobody reported, and every model fills a missing source
 *   with a name of its own.
 * - The editor's lists come from the SDK (CATALOGS, generated from schema/)
 *   through an admin endpoint, never from the .html.
 */

const { validate, ValidationError, CATALOGS, REQUIRED_DATA_FIELDS } = require("@iaes/sdk");

/** A configured text field: blank in the editor means "not set". */
function configured(raw) {
  return raw === "" || raw === null || raw === undefined ? undefined : raw;
}

/** The editor's way to write each kind of field, read back for the SDK. */
const FROM_EDITOR = {
  text: (raw) => configured(raw),
  // A number typed in the editor. Blank is "not set"; 0 is a value. Anything
  // that is not a number goes as typed, and validation names it.
  number: (raw) => {
    const v = configured(raw);
    if (v === undefined) return undefined;
    const n = Number(v);
    return typeof v === "string" && v.trim() !== "" && Number.isFinite(n) ? n : v;
  },
  // Three states, never a checkbox: "false" is an assertion, and the editor
  // must be able to say nothing.
  boolean: (raw) => (raw === "true" ? true : raw === "false" ? false : undefined),
  // A comma-separated list.
  list: (raw) => {
    const v = configured(raw);
    if (typeof v !== "string") return v;
    const items = v.split(",").map((s) => s.trim()).filter((s) => s !== "");
    return items.length ? items : undefined;
  },
  // Not settable in the editor (an object); only the message carries it.
  message: () => undefined,
};

/**
 * The time of the event, from the message, if it gives one: a non-blank string
 * (the schema judges its format), a valid Date, or a finite number of
 * milliseconds since the epoch. Absent, null or blank: the SDK uses the time of
 * sending, as the other builders do. Anything else is refused rather than
 * replaced by "now".
 */
function eventTime(raw) {
  if (raw === undefined || raw === null) return { time: undefined };
  if (typeof raw === "string") return { time: raw.trim() === "" ? undefined : raw };
  if (typeof raw === "number" && Number.isFinite(raw)) return { time: new Date(raw) };
  if (raw instanceof Date && !Number.isNaN(raw.getTime())) return { time: raw };
  return { refused: true };
}

/**
 * Register one builder node.
 *
 * spec.node       the Node-RED type, e.g. "iaes-completion"
 * spec.eventType  the IAES event type it builds
 * spec.Model      the SDK model class
 * spec.fields     [[data field, editor property, kind]]; kind is a key of FROM_EDITOR
 */
function registerBuilder(RED, spec) {
  const required = REQUIRED_DATA_FIELDS[spec.eventType];
  const lists = CATALOGS[spec.eventType] || {};
  if (!required) throw new Error(`@iaes/sdk does not publish ${spec.eventType}`);

  RED.httpAdmin.get(`/${spec.node}/vocabulary`, RED.auth.needsPermission(`${spec.node}.read`), function (req, res) {
    const out = {};
    for (const [field, values] of Object.entries(lists)) out[field] = [...values];
    res.json(out);
  });

  function BuilderNode(config) {
    RED.nodes.createNode(this, config);
    const node = this;

    node.on("input", function (msg, send, done) {
      send = send || function () { node.send.apply(node, arguments); };
      done = done || function (err) { if (err) node.error(err, msg); };

      function refuse(text, status) {
        node.status({ fill: "red", shape: "dot", text: status });
        done(new Error(`${spec.eventType} not sent: ${text}`));
      }

      const fields = typeof msg.payload === "object" && msg.payload !== null && !Array.isArray(msg.payload)
        ? msg.payload : {};
      const has = (obj, name) => Object.prototype.hasOwnProperty.call(obj, name);
      const given = (name) => has(fields, name) || has(msg, name);
      const fromMessage = (name) => (has(fields, name) ? fields[name] : msg[name]);

      // An envelope field comes from msg only: the payload holds `data`.
      const envelopeField = (name, editorValue) => (has(msg, name) ? msg[name] : editorValue);
      const assetId = envelopeField("asset_id", configured(config.assetId));
      const source = envelopeField("source", configured(config.source) === undefined ? "node_red" : config.source);

      const data = {};
      for (const [field, property, kind] of spec.fields) {
        data[field] = given(field) ? fromMessage(field) : FROM_EDITOR[kind](config[property]);
      }

      const absent = (v) => v === undefined || v === null;
      const missingData = required.filter((f) => absent(data[f]));
      const missingEnvelope = [["asset_id", assetId], ["source", source]].filter(([, v]) => absent(v)).map(([f]) => f);
      if (missingData.length || missingEnvelope.length) {
        // Each says where it can come from: an envelope field is not read from the payload.
        const where = [];
        if (missingData.length) where.push(`${missingData.join(", ")} in msg.payload, on msg or in the editor`);
        if (missingEnvelope.length) where.push(`${missingEnvelope.join(", ")} on msg or in the editor (not in msg.payload)`);
        const missing = missingData.concat(missingEnvelope);
        refuse(`${missing.join(", ")} ${missing.length === 1 ? "is" : "are"} required: give ${where.join("; ")}.`,
          "missing " + missing.join(", "));
        return;
      }

      const when = eventTime(fromMessage("timestamp"));
      if (when.refused) {
        refuse("msg.timestamp is not a time: give an RFC 3339 string, a Date or milliseconds since the epoch, " +
          "or leave it out to use the time of sending.", "bad timestamp");
        return;
      }

      let envelope;
      try {
        envelope = new spec.Model({
          ...data,
          asset_id: assetId,
          source,
          timestamp: when.time,
          asset_name: envelopeField("asset_name", configured(config.assetName)),
          plant: envelopeField("plant", configured(config.plant)),
          area: envelopeField("area", configured(config.area)),
          // A correlation_id absent or null: the SDK starts a fresh chain, as for every builder.
          // A source_event_id absent or null is omitted.
          source_event_id: envelopeField("source_event_id", undefined),
          correlation_id: envelopeField("correlation_id", undefined),
        }).toJSON();
      } catch (err) {
        refuse(err.message, "not built");
        return;
      }

      try {
        validate(envelope);
      } catch (err) {
        if (!(err instanceof ValidationError)) {
          done(err);
          return;
        }
        const errors = err.errors && err.errors.length ? err.errors : [err.message];
        refuse("the event would be invalid: " + errors.join("; "),
          errors.length === 1 ? "invalid: 1 error" : "invalid: " + errors.length + " errors");
        return;
      }

      msg.payload = envelope;
      msg.iaes_event_type = spec.eventType;
      node.status({ fill: "green", shape: "dot", text: spec.status ? spec.status(envelope.data) : "sent" });
      send(msg);
      done();
    });
  }

  // The declaration, for the tests: they read the fields from here, not from the text of the file.
  BuilderNode.spec = spec;
  RED.nodes.registerType(spec.node, BuilderNode);
}

module.exports = { registerBuilder, FROM_EDITOR, eventTime };
