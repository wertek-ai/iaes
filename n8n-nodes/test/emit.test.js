/**
 * The emit node, driven the way n8n drives it, from `dist/`.
 *
 * The first defect here was found by the reference scenarios, not by a suite:
 * a 4.2 mm/s RMS reading could not say "rms" from this node, because the form
 * had no field for `units_qualifier`. The same story told in Python,
 * TypeScript and Node-RED carried the qualifier and n8n silently did not --
 * a consumer comparing the four would have seen one measurement that could be
 * peak, peak-to-peak or RMS, and no way to tell.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const { IaesEmit } = require(path.join(__dirname, '..', 'dist', 'nodes', 'IaesEmit', 'IaesEmit.node.js'));

/** Drive the node with one empty item and the given parameters; defaults fill the rest. */
async function emit(params) {
  const node = new IaesEmit();
  const defaults = new Map(node.description.properties.map((p) => [p.name, p.default]));
  const context = {
    getInputData: () => [{ json: {} }],
    getNodeParameter: (name) => (name in params ? params[name] : defaults.get(name)),
  };
  const [items] = await node.execute.call(context);
  return items[0].json;
}

const measurement = {
  eventType: 'asset.measurement',
  assetId: 'MOTOR-001',
  source: 'sensor.line1',
  measurementType: 'vibration_velocity',
  value: 4.2,
  unit: 'mm/s',
  outputMode: 'envelope',
};

test('a measurement can say how its value was derived', async () => {
  const event = await emit({ ...measurement, unitsQualifier: 'rms' });
  assert.equal(event.data.units_qualifier, 'rms');
});

test('an empty qualifier is omitted, not sent as ""', async () => {
  // The schema types the field as string or null; an empty string would be a
  // qualifier that says nothing while claiming to say something.
  const event = await emit({ ...measurement, unitsQualifier: '' });
  assert.ok(!('units_qualifier' in event.data), `got ${JSON.stringify(event.data)}`);
});

test('the chain parameters reach the envelope', async () => {
  const chain = '3f2504e0-4f89-11d3-9a0c-0305e82c3303';
  const parent = '9b2e7c1a-2f4e-4c3b-8d1e-5a6f7b8c9d0e';
  const event = await emit({ ...measurement, correlationId: chain, sourceEventId: parent });
  assert.equal(event.correlation_id, chain);
  assert.equal(event.source_event_id, parent);
});

// ---------------------------------------------------------------------------
// The class, not three fields. IAES_SPEC.md: "A producer MUST omit an optional
// field it was not given rather than substitute a value for it." A form is a
// producer, and a form default with a meaning is that substitution. This test
// drives the node with ONLY the schema's required fields and compares what it
// emits with what the SDK itself emits for the same required fields. Whatever
// the SDK adds is the SDK's business (and identical in every implementation);
// whatever the FORM adds on top is a default asserting something nobody said.
// It found failure_confirmed: false, triggered_by: "threshold" and
// recommended_due_days: 7, and it will find the next one.

const sdk = require('@iaes/sdk');
const fs = require('node:fs');

const SCHEMAS = path.join(path.dirname(require.resolve('@iaes/sdk/package.json')), 'schemas');

// Per event type: the SDK class, and the form parameter that carries each
// required schema field, with a valid value for it.
const REQUIRED = {
  'asset.measurement': { Model: sdk.AssetMeasurement, fields: { measurement_type: ['measurementType', 'vibration_velocity'], value: ['value', 4.2], unit: ['unit', 'mm/s'] } },
  'asset.health': { Model: sdk.AssetHealth, fields: { health_index: ['healthIndex', 0.58], severity: ['severity', 'high'] } },
  'asset.hierarchy': { Model: sdk.AssetHierarchy, fields: { hierarchy_level: ['hierarchyLevel', 'equipment'], relationship_type: ['relationshipType', 'child_of'] } },
  'maintenance.work_order_intent': { Model: sdk.WorkOrderIntent, fields: { title: ['woTitle', 'Inspect'], priority: ['woPriority', 'high'] } },
  'maintenance.completion': { Model: sdk.MaintenanceCompletion, fields: { work_order_id: ['workOrderId', 'WO-1'], status: ['completionStatus', 'completed'] } },
  'sensor.registration': { Model: sdk.SensorRegistration, fields: { sensor_id: ['regSensorId', 'S-1'], registration_status: ['registrationStatus', 'registered'] } },
  'maintenance.spare_part_usage': { Model: sdk.SparePartUsage, fields: { work_order_id: ['spareWoId', 'WO-1'], spare_part_id: ['sparePartId', 'P-1'], quantity_used: ['quantityUsed', 1] } },
  // asset.state also requires the envelope timestamp: for this type it is the fact.
  'asset.state': { Model: sdk.AssetState, fields: { state: ['assetState', 'up'] }, envelope: { timestamp: ['timestamp', '2026-10-07T06:10:00Z'] } },
};

for (const [eventType, { Model, fields, envelope = {} }] of Object.entries(REQUIRED)) {
  test(`${eventType}: the form adds nothing the SDK would not (only required fields given)`, async () => {
    // The mapping above must cover exactly the schema's required list, or
    // this test would be quietly checking the wrong fields.
    const schema = JSON.parse(fs.readFileSync(path.join(SCHEMAS, `${eventType.replace('.', '-').replace(/_/g, '-')}.schema.json`), 'utf-8'));
    assert.deepEqual(Object.keys(fields).sort(), [...schema.properties.data.required].sort(),
      `${eventType}: this test's required-field map is out of step with the schema`);

    const params = { eventType, assetId: 'A-1', source: 'test', outputMode: 'envelope' };
    const sdkInit = { asset_id: 'A-1', source: 'test' };
    for (const [field, [param, value]] of Object.entries({ ...fields, ...envelope })) { params[param] = value; sdkInit[field] = value; }

    const fromForm = await emit(params);
    const fromSdk = new Model(sdkInit).toJSON();
    const extra = Object.keys(fromForm.data).filter((k) => !(k in fromSdk.data));
    assert.deepEqual(extra, [],
      `${eventType}: the form asserted ${JSON.stringify(extra)} without being told to (${JSON.stringify(fromForm.data)})`);
    assert.deepEqual(fromForm.data, fromSdk.data);
  });
}

test('failure_confirmed is three-state, and an explicit "false" is still an assertion', async () => {
  const base = { eventType: 'maintenance.completion', assetId: 'A-1', source: 'test', workOrderId: 'WO-1', completionStatus: 'completed', outputMode: 'envelope' };
  assert.ok(!('failure_confirmed' in (await emit(base)).data), 'unspecified must be omitted');
  assert.equal((await emit({ ...base, failureConfirmed: 'false' })).data.failure_confirmed, false);
  assert.equal((await emit({ ...base, failureConfirmed: 'true' })).data.failure_confirmed, true);
  // Workflows saved before 2.0.2 carry a boolean. It was an explicit choice.
  assert.equal((await emit({ ...base, failureConfirmed: false })).data.failure_confirmed, false);
});

// asset.hierarchy (2.1.1): the eighth published type. Built with the SDK; the
// two lists come from the schema through CATALOGS, and every optional field the
// form leaves empty is omitted rather than sent as "".
const hierarchy = { eventType: 'asset.hierarchy', assetId: 'PUMP-001', source: 'test', outputMode: 'envelope', hierarchyLevel: 'equipment', relationshipType: 'child_of' };

test('asset.hierarchy: a full event is valid and carries what the form said', async () => {
  const event = await emit({
    ...hierarchy, parentAssetId: 'LINE-1', assetType: 'centrifugal_pump', manufacturer: 'Acme',
    assetModel: 'P-200', serialNumber: 'SN-9', location: 'Bay 3', isActive: 'true',
  });
  sdk.validate(event);
  assert.equal(event.event_type, 'asset.hierarchy');
  assert.deepEqual(event.data, {
    hierarchy_level: 'equipment', relationship_type: 'child_of', parent_asset_id: 'LINE-1',
    asset_type: 'centrifugal_pump', serial_number: 'SN-9', manufacturer: 'Acme', model: 'P-200',
    location: 'Bay 3', is_active: true,
  });
});

test('asset.hierarchy: empty optional fields are omitted, not sent as ""', async () => {
  const event = await emit({ ...hierarchy, parentAssetId: '', assetType: '', manufacturer: '', assetModel: '', serialNumber: '', location: '' });
  sdk.validate(event);
  assert.deepEqual(event.data, { hierarchy_level: 'equipment', relationship_type: 'child_of' });
});

test('asset.hierarchy: is_active is three-state, and an explicit "false" is still an assertion', async () => {
  assert.ok(!('is_active' in (await emit(hierarchy)).data), 'unspecified must be omitted');
  assert.equal((await emit({ ...hierarchy, isActive: 'false' })).data.is_active, false);
  assert.equal((await emit({ ...hierarchy, isActive: 'true' })).data.is_active, true);
});

test('asset.hierarchy: the two lists are those of the schema, from the SDK', () => {
  const schema = JSON.parse(fs.readFileSync(path.join(SCHEMAS, 'asset-hierarchy.schema.json'), 'utf-8')).properties.data.properties;
  const props = new Map(new IaesEmit().description.properties.map((p) => [p.name, p]));
  assert.deepEqual(props.get('hierarchyLevel').options.map((o) => o.value), schema.hierarchy_level.enum);
  assert.deepEqual(props.get('relationshipType').options.map((o) => o.value), schema.relationship_type.enum);
});

// ---------------------------------------------------------------------------
// A valid value is not a sentinel. The schemas give several optional numerics
// `minimum: 0`, so 0 is an answer -- RUL zero, due now, zero seconds -- and the
// form used to collapse it to "not given" with `|| undefined`. This is a
// census: every optional numeric with minimum 0 in the six schemas is either
// mapped to a form parameter here, where 0 must survive to the wire, or
// declared NOT exposed. A new numeric on the form that is in neither list
// fails the census.

const EXPOSED = {
  // schema field -> [event type, form parameter, the params that make the event valid]
  rul_days: ['asset.health', 'rulDays', { healthIndex: 0.5, severity: 'high' }],
  recommended_due_days: ['maintenance.work_order_intent', 'recommendedDueDays', { woTitle: 'Inspect', woPriority: 'high' }],
  actual_duration_seconds: ['maintenance.completion', 'durationSeconds', { workOrderId: 'WO-1', completionStatus: 'completed' }],
};
const NOT_EXPOSED = [
  'sampling_rate_hz', 'acquisition_duration_s', 'estimated_downtime_hours',
  'checklist_completion_pct', 'spare_parts_count', 'unit_cost', 'total_cost',
  // Not on the form at all. They WERE given a default by the SDK itself, in
  // both languages, against the specification's own example; fixed in 2.0.2
  // (npm/test/absent-scores.test.js and tests/test_models.py keep it fixed).
  'anomaly_score', 'fault_confidence',
];

test('the census of optional numerics that allow zero is complete', () => {
  const census = new Set();
  for (const file of fs.readdirSync(SCHEMAS).filter((f) => f.endsWith('.schema.json') && !f.startsWith('iaes-envelope') && !f.startsWith('asset-hierarchy'))) {
    const data = JSON.parse(fs.readFileSync(path.join(SCHEMAS, file), 'utf-8')).properties.data;
    const required = new Set(data.required || []);
    for (const [name, def] of Object.entries(data.properties)) {
      const types = [].concat(def.type);
      if (!required.has(name) && def.minimum === 0 && (types.includes('number') || types.includes('integer'))) census.add(name);
    }
  }
  assert.deepEqual([...census].sort(), [...Object.keys(EXPOSED), ...NOT_EXPOSED].sort(),
    'a numeric optional that allows zero is neither mapped to the form nor declared unexposed');
  // And the "not exposed" list must be true: none of those is a form parameter's field.
  const params = new Set(new IaesEmit().description.properties.map((p) => p.name));
  for (const [, [, param]] of Object.entries(EXPOSED)) assert.ok(params.has(param), `${param} is not a form parameter`);
});

for (const [field, [eventType, param, valid]] of Object.entries(EXPOSED)) {
  test(`${field}: zero survives to the wire, unspecified is omitted`, async () => {
    const base = { eventType, assetId: 'A-1', source: 'test', outputMode: 'envelope', ...valid };
    assert.equal((await emit({ ...base, [param]: 0 })).data[field], 0, '0 is a valid value and must be emitted');
    assert.equal((await emit({ ...base, [param]: 7 })).data[field], 7);
    assert.ok(!(field in (await emit(base)).data), 'the form default must mean "not specified"');
    assert.ok(!(field in (await emit({ ...base, [param]: -1 })).data), '-1 is the sentinel and must be omitted');
  });
}


// ---------------------------------------------------------------------------
// asset.state (IAES 2.1). Built with the SDK and validated with the SDK before
// it leaves; the node keeps no copy of the type's rules. The timestamp is the
// fact for this type (IAES_SPEC.md, asset.state, rule 2): without it the node
// fails and emits nothing, never "now".

const stateBase = { eventType: 'asset.state', assetId: 'PUMP-001', source: 'test', outputMode: 'envelope', timestamp: '2026-10-07T06:10:00Z' };

test('asset.state: an up event is valid, carries no content_hash and keeps the given timestamp', async () => {
  const event = await emit({ ...stateBase, assetState: 'up' });
  sdk.validate(event);
  assert.equal(event.event_type, 'asset.state');
  assert.ok(!('content_hash' in event), 'asset.state carries no content_hash');
  assert.equal(event.timestamp, '2026-10-07T06:10:00Z');
  assert.deepEqual(event.data, { state: 'up' });
});

test('asset.state: a down event with its kind and a published cause', async () => {
  const event = await emit({ ...stateBase, assetState: 'down', downKind: 'unplanned', downCause: 'other_unplanned', stateDetail: 'trip' });
  sdk.validate(event);
  assert.deepEqual(event.data, { state: 'down', down_kind: 'unplanned', down_cause: 'other_unplanned', detail: 'trip' });
});

// A number or an object from an expression is refused too: the SDK would turn a falsy one into "now".
for (const timestamp of ['', '   ', 0, 1791000000000, null]) {
  test(`asset.state: timestamp ${JSON.stringify(timestamp)} fails and names the Timestamp field`, async () => {
    await assert.rejects(emit({ ...stateBase, timestamp, assetState: 'up' }), /set Timestamp/);
  });
}

test('asset.state: down left on (Choose) is invalid and not emitted', async () => {
  await assert.rejects(emit({ ...stateBase, assetState: 'down' }), /would be invalid/);
});

test('asset.state: a published cause that disagrees with its kind is not emitted', async () => {
  await assert.rejects(emit({ ...stateBase, assetState: 'down', downKind: 'planned', downCause: 'corrective_maintenance' }), /would be invalid/);
});

test('asset.state: the down fields are not read for an up event, nor up_mode for a down one', async () => {
  const up = await emit({ ...stateBase, assetState: 'up', downKind: 'planned', downCause: 'other_planned', upMode: 'running' });
  assert.deepEqual(up.data, { state: 'up', up_mode: 'running' });
  const down = await emit({ ...stateBase, assetState: 'down', downKind: 'planned', upMode: 'running' });
  assert.deepEqual(down.data, { state: 'down', down_kind: 'planned' });
});

test('asset.state: the form lists are those of the schema, and the open fields suggest the published values', () => {
  const schema = JSON.parse(fs.readFileSync(path.join(SCHEMAS, 'asset-state.schema.json'), 'utf-8')).properties.data.properties;
  const props = new Map(new IaesEmit().description.properties.map((p) => [p.name, p]));
  const values = (name) => props.get(name).options.map((o) => o.value).filter((v) => v !== '');
  assert.deepEqual(values('assetState'), schema.state.enum);
  assert.deepEqual(values('downKind'), schema.down_kind.enum);
  assert.deepEqual(values('previousState'), schema.previous_state.enum.filter((v) => v !== null));
  for (const v of schema.down_cause.examples) assert.ok(props.get('downCause').description.includes(v), v);
  for (const v of schema.up_mode.examples) assert.ok(props.get('upMode').description.includes(v), v);
});
