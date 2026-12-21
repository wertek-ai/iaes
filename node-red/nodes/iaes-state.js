module.exports = function (RED) {
  const { AssetState, validate, ValidationError, CATALOGS, DownCause, UpMode } = require("@iaes/sdk");

  /**
   * The editor's lists, served from the SDK, which generates them from
   * schema/ (tools/generate_from_schema.py). Never written into
   * iaes-state.html: a list copied into a form drifts from the schema, and on
   * 2026-10-06 two had (n8n's iso_13374_status and triggered_by). state,
   * down_kind and previous_state are closed; down_cause and up_mode are open,
   * so their published values are suggestions, never a constraint.
   */
  function vocabulary() {
    const closed = CATALOGS["asset.state"];
    return {
      state: [...closed.state],
      down_kind: [...closed.down_kind],
      previous_state: [...closed.previous_state],
      down_cause: Object.values(DownCause),
      up_mode: Object.values(UpMode),
    };
  }

  RED.httpAdmin.get("/iaes-state/vocabulary", RED.auth.needsPermission("iaes-state.read"), function (req, res) {
    res.json(vocabulary());
  });

  /** A configured text field: blank in the editor means "not set". */
  function configured(raw) {
    return raw === "" || raw === null || raw === undefined ? undefined : raw;
  }

  /**
   * The instant of the transition, from the message: a non-blank string (the
   * schema judges its format), a valid Date, or a finite number of
   * milliseconds since the epoch, which is what Date.now() and the inject node
   * give. Anything else is "not given". Nothing falsy may reach the SDK: its
   * builder fills a falsy timestamp with the current time.
   */
  function transitionTime(raw) {
    if (typeof raw === "string") return raw.trim() === "" ? undefined : raw;
    if (typeof raw === "number") return Number.isFinite(raw) ? new Date(raw) : undefined;
    if (raw instanceof Date) return Number.isNaN(raw.getTime()) ? undefined : raw;
    return undefined;
  }

  function IaesStateNode(config) {
    RED.nodes.createNode(this, config);
    const node = this;

    node.on("input", function (msg, send, done) {
      send = send || function () { node.send.apply(node, arguments); };
      done = done || function (err) { if (err) node.error(err, msg); };

      function refuse(text, status) {
        node.status({ fill: "red", shape: "dot", text: status });
        done(new Error(text));
      }

      // msg.payload can be the state itself ("up" / "down") or an object of fields.
      let fields = {};
      if (typeof msg.payload === "string") {
        fields = { state: msg.payload };
      } else if (typeof msg.payload === "object" && msg.payload !== null) {
        fields = msg.payload;
      }
      // A field the message carries is what the message says, as given, even
      // when it is null or "": the payload first, then msg. Only a field the
      // message does not carry at all takes the editor's value. Otherwise an
      // explicit `down_kind: null` would be replaced by the editor's "planned",
      // and the event would assert what nobody said.
      const has = (obj, name) => Object.prototype.hasOwnProperty.call(obj, name);
      const given = (name) => has(fields, name) || has(msg, name);
      const fromMessage = (name) => (has(fields, name) ? fields[name] : msg[name]);
      const field = (name, editorValue) => (given(name) ? fromMessage(name) : editorValue);

      // For asset.state the timestamp IS the fact (IAES_SPEC.md, asset.state,
      // rule 2). "Now" would be a valid event and a wrong down interval, so
      // this node never supplies it.
      const timestamp = transitionTime(fromMessage("timestamp"));
      if (timestamp === undefined) {
        refuse(
          "asset.state not sent: set msg.timestamp (or payload.timestamp) to the instant of the transition. " +
            "This node never uses the time of sending, which would give a wrong down interval.",
          "no timestamp",
        );
        return;
      }

      const state = field("state", configured(config.state));
      // The editor's values for one state apply to events of that state only:
      // they are a default for "when the asset goes down" or "when it comes
      // back up". What the MESSAGE says goes to the SDK as given, and a
      // contradiction there is refused by validation below.
      const whenDown = state === "down";
      const whenUp = state === "up";

      let envelope;
      try {
        envelope = new AssetState({
          asset_id: msg.asset_id || config.assetId,
          source: msg.source || config.source || "node_red",
          timestamp,
          state,
          down_kind: field("down_kind", whenDown ? configured(config.downKind) : undefined),
          down_cause: field("down_cause", whenDown ? configured(config.downCause) : undefined),
          up_mode: field("up_mode", whenUp ? configured(config.upMode) : undefined),
          previous_state: field("previous_state", configured(config.previousState)),
          detail: field("detail", configured(config.detail)),
          work_order_id: field("work_order_id", undefined),
          reason: field("reason", configured(config.reason)),
          asset_name: msg.asset_name || configured(config.assetName),
          plant: msg.plant || configured(config.plant),
          area: msg.area || configured(config.area),
          source_event_id: msg.source_event_id || undefined,
          correlation_id: msg.correlation_id || undefined,
        }).toJSON();
      } catch (err) {
        refuse("asset.state not sent: " + err.message, "not built");
        return;
      }

      // The rules of asset.state (a down state says whether it was planned, an
      // up state carries no down fields, a published cause agrees with its
      // kind) live in the schema. The SDK's validate applies them; this node
      // keeps no copy.
      try {
        validate(envelope);
      } catch (err) {
        if (!(err instanceof ValidationError)) {
          done(err);
          return;
        }
        const errors = err.errors && err.errors.length ? err.errors : [err.message];
        refuse("asset.state not sent, the event would be invalid: " + errors.join("; "),
          errors.length === 1 ? "invalid: 1 error" : "invalid: " + errors.length + " errors");
        return;
      }

      msg.payload = envelope;
      msg.iaes_event_type = "asset.state";
      node.status({ fill: "green", shape: "dot", text: envelope.data.state });
      send(msg);
      done();
    });
  }

  RED.nodes.registerType("iaes-state", IaesStateNode);
};
