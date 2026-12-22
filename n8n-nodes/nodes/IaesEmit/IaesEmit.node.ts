import type {
	IDataObject,
	IExecuteFunctions,
	INodeExecutionData,
	INodeType,
	INodeTypeDescription,
} from 'n8n-workflow';

import {
	CATALOGS,
	MeasurementType,
	AssetMeasurement,
	AssetHealth,
	WorkOrderIntent,
	MaintenanceCompletion,
	AssetHierarchy,
	SensorRegistration,
	SparePartUsage,
	AssetState,
	DownCause,
	UpMode,
	validate,
	ValidationError,
} from '@iaes/sdk';

/**
 * Option lists come from the SDK, which takes them from schema/
 * (tools/generate_from_schema.py). They used to be written here by hand, and on
 * 2026-10-06 two had drifted: iso_13374_status had no `unknown` and
 * triggered_by no `alert`, so this form could not emit two values the schemas
 * allow. tests/test_rules_live_in_the_schema.py now fails if a catalogue is
 * copied into this file again.
 */
const LABELS: Record<string, string> = {
	ai_diagnosis: 'AI Diagnosis',
	threshold: 'Threshold Alert',
	thd_voltage: 'THD Voltage',
	thd_current: 'THD Current',
	rms: 'RMS',
	true_rms: 'True RMS',
};

function label(value: string): string {
	return LABELS[value] ?? value.split('_').map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(' ');
}

function valueOptions(values: readonly string[]): Array<{ name: string; value: string }> {
	return values.map((value) => ({ name: label(value), value }));
}

/** The closed catalogue of a schema field, optionally led by an empty choice. */
function catalogOptions(
	eventType: string,
	field: string,
	none?: string,
): Array<{ name: string; value: string }> {
	const values = CATALOGS[eventType]?.[field];
	if (!values) throw new Error(`no catalogue for ${eventType} data.${field} in @iaes/sdk`);
	return (none === undefined ? [] : [{ name: none, value: '' }]).concat(valueOptions(values));
}

/**
 * A tri-state parameter (Failure Confirmed, Is Active), plus the boolean that
 * workflows saved before 2.0.2 still carry for Failure Confirmed: those were
 * explicit choices, so they keep their meaning. Anything unspecified omits the
 * field.
 */
function optionalBoolean(raw: unknown): boolean | undefined {
	if (typeof raw === 'boolean') return raw;
	if (raw === 'true') return true;
	if (raw === 'false') return false;
	return undefined;
}

/**
 * An optional numeric field whose schema allows zero. The sentinel for "not
 * specified" has to live OUTSIDE the field's domain: `|| undefined` collapsed
 * a legitimate 0 -- RUL zero, due now, zero seconds -- into "not given", and
 * the schema's `minimum: 0` says 0 is an answer. -1 (the form's default) is
 * not a value any of these fields can carry, so it is the one that means
 * "say nothing".
 */
function optionalNumber(raw: unknown): number | undefined {
	if (typeof raw !== 'number' || !Number.isFinite(raw) || raw < 0) return undefined;
	return raw;
}

export class IaesEmit implements INodeType {
	description: INodeTypeDescription = {
		displayName: 'IAES Emit',
		name: 'iaesEmit',
		icon: 'file:iaes.svg',
		group: ['transform'],
		version: 1,
		subtitle: '={{$parameter["eventType"]}}',
		description: 'Emit an IAES industrial asset event',
		defaults: { name: 'IAES Emit' },
		inputs: ['main'],
		outputs: ['main'],
		credentials: [
			{
				name: 'iaesApi',
				required: false,
			},
		],
		properties: [
			// ── Event type selector ──
			{
				displayName: 'Event Type',
				name: 'eventType',
				type: 'options',
				noDataExpression: true,
				options: [
					{ name: 'Asset Health', value: 'asset.health' },
					{ name: 'Asset Hierarchy', value: 'asset.hierarchy' },
					{ name: 'Asset Measurement', value: 'asset.measurement' },
					{ name: 'Asset State (Up / Down)', value: 'asset.state' },
					{ name: 'Work Order Intent', value: 'maintenance.work_order_intent' },
					{ name: 'Maintenance Completion', value: 'maintenance.completion' },
					{ name: 'Sensor Registration', value: 'sensor.registration' },
					{ name: 'Spare Part Usage', value: 'maintenance.spare_part_usage' },
				],
				default: 'asset.health',
				description: 'IAES event type to emit',
			},

			// ── Common fields ──
			{
				displayName: 'Asset ID',
				name: 'assetId',
				type: 'string',
				default: '',
				required: true,
				placeholder: 'PUMP-001',
				description: 'Unique asset identifier',
			},
			{
				displayName: 'Source',
				name: 'source',
				type: 'string',
				default: 'n8n',
				description: 'Event source identifier',
			},
			{
				displayName: 'Asset Name',
				name: 'assetName',
				type: 'string',
				default: '',
				description: 'Human-readable asset name (optional)',
			},
			{
				displayName: 'Plant',
				name: 'plant',
				type: 'string',
				default: '',
			},
			{
				displayName: 'Area',
				name: 'area',
				type: 'string',
				default: '',
			},
			{
				displayName: 'Correlation ID',
				name: 'correlationId',
				type: 'string',
				default: '',
				description: 'Shared ID for related events (auto-generated if empty)',
			},
			{
				displayName: 'Source Event ID',
				name: 'sourceEventId',
				type: 'string',
				default: '',
				description: 'Event ID that triggered this event (optional)',
			},

			// ── asset.health fields ──
			{
				displayName: 'Health Index',
				name: 'healthIndex',
				type: 'number',
				default: 1.0,
				typeOptions: { minValue: 0, maxValue: 1, numberPrecision: 2 },
				description: '1.0 = healthy, 0.0 = failed',
				displayOptions: { show: { eventType: ['asset.health'] } },
			},
			{
				displayName: 'Severity',
				name: 'severity',
				type: 'options',
				options: catalogOptions('asset.health', 'severity'),
				default: 'info',
				displayOptions: { show: { eventType: ['asset.health'] } },
			},
			{
				displayName: 'Condition Trend',
				name: 'conditionTrend',
				type: 'options',
				options: catalogOptions('asset.health', 'condition_trend', '(None)'),
				default: '',
				description: 'Condition trend direction',
				displayOptions: { show: { eventType: ['asset.health'] } },
			},
			{
				displayName: 'Failure Mode',
				name: 'failureMode',
				type: 'string',
				default: '',
				placeholder: 'bearing_inner_race',
				displayOptions: { show: { eventType: ['asset.health'] } },
			},
			{
				displayName: 'RUL (Days)',
				name: 'rulDays',
				type: 'number',
				default: -1,
				description: 'Remaining useful life in days. 0 is a valid answer (no life left); -1 = not specified, the field is omitted.',
				displayOptions: { show: { eventType: ['asset.health'] } },
			},
			{
				displayName: 'Recommended Action',
				name: 'recommendedAction',
				type: 'string',
				default: '',
				displayOptions: { show: { eventType: ['asset.health'] } },
			},
			{
				displayName: 'ISO 13374 Status',
				name: 'iso13374Status',
				type: 'options',
				options: catalogOptions('asset.health', 'iso_13374_status', '(None)'),
				default: '',
				displayOptions: { show: { eventType: ['asset.health'] } },
			},

			// ── asset.measurement fields ──
			{
				displayName: 'Measurement Type',
				name: 'measurementType',
				type: 'options',
				options: valueOptions(Object.values(MeasurementType)),
				default: 'vibration_velocity',
				displayOptions: { show: { eventType: ['asset.measurement'] } },
			},
			{
				displayName: 'Value',
				name: 'value',
				type: 'number',
				default: 0,
				typeOptions: { numberPrecision: 4 },
				displayOptions: { show: { eventType: ['asset.measurement'] } },
			},
			{
				displayName: 'Unit',
				name: 'unit',
				type: 'string',
				default: 'mm/s',
				placeholder: 'mm/s, g, °C, A, V',
				displayOptions: { show: { eventType: ['asset.measurement'] } },
			},
			{
				displayName: 'Sensor ID',
				name: 'sensorId',
				type: 'string',
				default: '',
				displayOptions: { show: { eventType: ['asset.measurement'] } },
			},
			{
				displayName: 'Units Qualifier',
				name: 'unitsQualifier',
				type: 'options',
				options: catalogOptions('asset.measurement', 'units_qualifier', '(None)'),
				default: '',
				description: 'How the value was derived from the signal (optional). The schema field is units_qualifier.',
				displayOptions: { show: { eventType: ['asset.measurement'] } },
			},

			// ── work_order_intent fields ──
			{
				displayName: 'Title',
				name: 'woTitle',
				type: 'string',
				default: '',
				required: true,
				placeholder: 'Replace bearing DE side',
				displayOptions: { show: { eventType: ['maintenance.work_order_intent'] } },
			},
			{
				displayName: 'Priority',
				name: 'woPriority',
				type: 'options',
				options: catalogOptions('maintenance.work_order_intent', 'priority'),
				default: 'medium',
				displayOptions: { show: { eventType: ['maintenance.work_order_intent'] } },
			},
			{
				displayName: 'Description',
				name: 'woDescription',
				type: 'string',
				typeOptions: { rows: 3 },
				default: '',
				displayOptions: { show: { eventType: ['maintenance.work_order_intent'] } },
			},
			// Optional schema fields start UNSPECIFIED. IAES_SPEC.md: "A producer
			// MUST omit an optional field it was not given rather than substitute
			// a value for it." A form default with a meaning -- "triggered by a
			// threshold", "due in 7 days", "failure not confirmed" -- is exactly
			// that substitution: the event would assert what nobody said. Found
			// by the reference scenarios, where the n8n work order and completion
			// carried three fields the other three implementations did not.
			{
				displayName: 'Triggered By',
				name: 'triggeredBy',
				type: 'options',
				options: catalogOptions('maintenance.work_order_intent', 'triggered_by', '(Not specified)'),
				default: '',
				displayOptions: { show: { eventType: ['maintenance.work_order_intent'] } },
			},
			{
				displayName: 'Recommended Due (Days)',
				name: 'recommendedDueDays',
				type: 'number',
				default: -1,
				description: 'Days until the work should be done. 0 is a valid answer (due now); -1 = not specified, the field is omitted.',
				displayOptions: { show: { eventType: ['maintenance.work_order_intent'] } },
			},

			// ── maintenance.completion fields ──
			{
				displayName: 'Work Order ID',
				name: 'workOrderId',
				type: 'string',
				default: '',
				required: true,
				displayOptions: { show: { eventType: ['maintenance.completion'] } },
			},
			{
				displayName: 'Completion Status',
				name: 'completionStatus',
				type: 'options',
				options: catalogOptions('maintenance.completion', 'status'),
				default: 'completed',
				displayOptions: { show: { eventType: ['maintenance.completion'] } },
			},
			{
				displayName: 'Duration (Seconds)',
				name: 'durationSeconds',
				type: 'number',
				default: -1,
				description: 'Actual duration of the work. 0 is a valid answer; -1 = not specified, the field is omitted.',
				displayOptions: { show: { eventType: ['maintenance.completion'] } },
			},
			{
				displayName: 'Failure Confirmed',
				name: 'failureConfirmed',
				type: 'options',
				// Three states, not a boolean: "not confirmed" is an assertion about
				// the predicted failure, and a form must be able to say nothing.
				options: [
					{ name: '(Not specified)', value: '' },
					{ name: 'Yes, the predicted failure was confirmed', value: 'true' },
					{ name: 'No, it was not', value: 'false' },
				],
				default: '',
				description: 'Whether the predicted failure was confirmed on inspection. Left unspecified, the field is omitted.',
				displayOptions: { show: { eventType: ['maintenance.completion'] } },
			},

			// ── asset.hierarchy fields ──
			{
				displayName: 'Hierarchy Level',
				name: 'hierarchyLevel',
				type: 'options',
				options: catalogOptions('asset.hierarchy', 'hierarchy_level'),
				default: 'equipment',
				description: 'The level of this asset (Asset ID) in the hierarchy',
				displayOptions: { show: { eventType: ['asset.hierarchy'] } },
			},
			{
				displayName: 'Relationship Type',
				name: 'relationshipType',
				type: 'options',
				options: catalogOptions('asset.hierarchy', 'relationship_type'),
				default: 'child_of',
				description: 'How this asset relates to Parent Asset ID',
				displayOptions: { show: { eventType: ['asset.hierarchy'] } },
			},
			{
				displayName: 'Parent Asset ID',
				name: 'parentAssetId',
				type: 'string',
				default: '',
				placeholder: 'LINE-1',
				description: 'The related asset. Left empty, the field is omitted.',
				displayOptions: { show: { eventType: ['asset.hierarchy'] } },
			},
			{
				displayName: 'Asset Type',
				name: 'assetType',
				type: 'string',
				default: '',
				placeholder: 'centrifugal_pump',
				displayOptions: { show: { eventType: ['asset.hierarchy'] } },
			},
			{
				displayName: 'Manufacturer',
				name: 'manufacturer',
				type: 'string',
				default: '',
				displayOptions: { show: { eventType: ['asset.hierarchy'] } },
			},
			{
				displayName: 'Model',
				name: 'assetModel',
				type: 'string',
				default: '',
				displayOptions: { show: { eventType: ['asset.hierarchy'] } },
			},
			{
				displayName: 'Serial Number',
				name: 'serialNumber',
				type: 'string',
				default: '',
				displayOptions: { show: { eventType: ['asset.hierarchy'] } },
			},
			{
				displayName: 'Location',
				name: 'location',
				type: 'string',
				default: '',
				displayOptions: { show: { eventType: ['asset.hierarchy'] } },
			},
			{
				displayName: 'Is Active',
				name: 'isActive',
				type: 'options',
				// Three states, not a boolean: "inactive" is an assertion about the
				// asset, and a form must be able to say nothing.
				options: [
					{ name: '(Not specified)', value: '' },
					{ name: 'Yes, the asset is active', value: 'true' },
					{ name: 'No, it is not', value: 'false' },
				],
				default: '',
				description: 'Whether the asset is in service. Left unspecified, the field is omitted.',
				displayOptions: { show: { eventType: ['asset.hierarchy'] } },
			},

			// ── sensor.registration fields ──
			{
				displayName: 'Sensor ID',
				name: 'regSensorId',
				type: 'string',
				default: '',
				required: true,
				displayOptions: { show: { eventType: ['sensor.registration'] } },
			},
			{
				displayName: 'Registration Status',
				name: 'registrationStatus',
				type: 'options',
				options: catalogOptions('sensor.registration', 'registration_status'),
				default: 'registered',
				displayOptions: { show: { eventType: ['sensor.registration'] } },
			},

			// ── spare_part_usage fields ──
			{
				displayName: 'Work Order ID',
				name: 'spareWoId',
				type: 'string',
				default: '',
				required: true,
				displayOptions: { show: { eventType: ['maintenance.spare_part_usage'] } },
			},
			{
				displayName: 'Spare Part ID',
				name: 'sparePartId',
				type: 'string',
				default: '',
				required: true,
				displayOptions: { show: { eventType: ['maintenance.spare_part_usage'] } },
			},
			{
				displayName: 'Quantity Used',
				name: 'quantityUsed',
				type: 'number',
				default: 1,
				displayOptions: { show: { eventType: ['maintenance.spare_part_usage'] } },
			},

			// ── asset.state fields (IAES 2.1) ──
			// The lists come from the SDK, which takes them from schema/. down_cause
			// and up_mode are open fields: their published values are suggestions,
			// so they are text with the suggestions in the description.
			{
				displayName: 'Timestamp (Instant of the Transition)',
				name: 'timestamp',
				type: 'string',
				default: '',
				required: true,
				placeholder: '={{ $json.changed_at }}',
				description: 'When the asset stopped or started, not when this runs. RFC 3339, e.g. 2026-10-07T06:10:00Z. Required: without it the node fails and emits nothing, because the time of sending would give a wrong down interval.',
				displayOptions: { show: { eventType: ['asset.state'] } },
			},
			{
				displayName: 'State',
				name: 'assetState',
				type: 'options',
				options: catalogOptions('asset.state', 'state'),
				default: 'down',
				displayOptions: { show: { eventType: ['asset.state'] } },
			},
			{
				displayName: 'Down Kind',
				name: 'downKind',
				type: 'options',
				options: catalogOptions('asset.state', 'down_kind', '(Choose)'),
				default: '',
				description: 'Whether the down time was planned. Required for a down state: left on (Choose), the event is invalid and is not emitted. No default, because a default would assert something nobody said.',
				displayOptions: { show: { eventType: ['asset.state'], assetState: ['down'] } },
			},
			{
				displayName: 'Down Cause',
				name: 'downCause',
				type: 'string',
				default: '',
				description: `Optional and open. Published values: ${Object.values(DownCause).join(', ')}. A published value must agree with Down Kind; any other value is valid and means "not classified".`,
				displayOptions: { show: { eventType: ['asset.state'], assetState: ['down'] } },
			},
			{
				displayName: 'Up Mode',
				name: 'upMode',
				type: 'string',
				default: '',
				description: `Optional and open: what the asset was doing while up. Published values: ${Object.values(UpMode).join(', ')}. Any other value is valid and means "not classified".`,
				displayOptions: { show: { eventType: ['asset.state'], assetState: ['up'] } },
			},
			{
				displayName: 'Previous State',
				name: 'previousState',
				type: 'options',
				options: catalogOptions('asset.state', 'previous_state', '(Not Set)'),
				default: '',
				displayOptions: { show: { eventType: ['asset.state'] } },
			},
			{
				displayName: 'Detail',
				name: 'stateDetail',
				type: 'string',
				default: '',
				placeholder: 'trip',
				displayOptions: { show: { eventType: ['asset.state'] } },
			},
			{
				displayName: 'Work Order ID',
				name: 'stateWorkOrderId',
				type: 'string',
				default: '',
				displayOptions: { show: { eventType: ['asset.state'] } },
			},
			{
				displayName: 'Reason',
				name: 'stateReason',
				type: 'string',
				default: '',
				displayOptions: { show: { eventType: ['asset.state'] } },
			},

			// ── Output mode ──
			{
				displayName: 'Output Mode',
				name: 'outputMode',
				type: 'options',
				options: [
					{ name: 'JSON Envelope (Default)', value: 'envelope' },
					{ name: 'Passthrough (Add to Input)', value: 'passthrough' },
				],
				default: 'envelope',
				description: 'How to output the IAES event',
			},
		],
	};

	async execute(this: IExecuteFunctions): Promise<INodeExecutionData[][]> {
		const items = this.getInputData();
		const results: INodeExecutionData[] = [];

		for (let i = 0; i < items.length; i++) {
			const eventType = this.getNodeParameter('eventType', i) as string;
			const assetId = this.getNodeParameter('assetId', i) as string;
			const source = this.getNodeParameter('source', i) as string;
			const assetName = this.getNodeParameter('assetName', i) as string || undefined;
			const plant = this.getNodeParameter('plant', i) as string || undefined;
			const area = this.getNodeParameter('area', i) as string || undefined;
			const correlationId = this.getNodeParameter('correlationId', i) as string || undefined;
			const sourceEventId = this.getNodeParameter('sourceEventId', i) as string || undefined;
			const outputMode = this.getNodeParameter('outputMode', i) as string;

			const base = { asset_id: assetId, source, asset_name: assetName, plant, area, correlation_id: correlationId, source_event_id: sourceEventId };

			let envelope: IDataObject;

			switch (eventType) {
				case 'asset.health': {
					const event = new AssetHealth({
						...base,
						health_index: this.getNodeParameter('healthIndex', i) as number,
						severity: this.getNodeParameter('severity', i) as string,
						condition_trend: (this.getNodeParameter('conditionTrend', i) as string) || undefined,
						failure_mode: (this.getNodeParameter('failureMode', i) as string) || undefined,
						rul_days: optionalNumber(this.getNodeParameter('rulDays', i)),
						recommended_action: (this.getNodeParameter('recommendedAction', i) as string) || undefined,
						iso_13374_status: (this.getNodeParameter('iso13374Status', i) as string) || undefined,
					});
					envelope = event.toJSON() as unknown as IDataObject;
					break;
				}
				case 'asset.measurement': {
					const event = new AssetMeasurement({
						...base,
						measurement_type: this.getNodeParameter('measurementType', i) as string,
						value: this.getNodeParameter('value', i) as number,
						unit: this.getNodeParameter('unit', i) as string,
						sensor_id: (this.getNodeParameter('sensorId', i) as string) || undefined,
						// Found by the reference scenarios: a 4.2 mm/s RMS reading could not
						// say "rms" from this node, so the same story told in n8n lost a
						// field the other three implementations carry.
						units_qualifier: (this.getNodeParameter('unitsQualifier', i) as string) || undefined,
					});
					envelope = event.toJSON() as unknown as IDataObject;
					break;
				}
				case 'maintenance.work_order_intent': {
					const event = new WorkOrderIntent({
						...base,
						title: this.getNodeParameter('woTitle', i) as string,
						priority: this.getNodeParameter('woPriority', i) as string,
						description: (this.getNodeParameter('woDescription', i) as string) || undefined,
						triggered_by: (this.getNodeParameter('triggeredBy', i) as string) || undefined,
						recommended_due_days: optionalNumber(this.getNodeParameter('recommendedDueDays', i)),
					});
					envelope = event.toJSON() as unknown as IDataObject;
					break;
				}
				case 'maintenance.completion': {
					const event = new MaintenanceCompletion({
						...base,
						work_order_id: this.getNodeParameter('workOrderId', i) as string,
						status: this.getNodeParameter('completionStatus', i) as string,
						actual_duration_seconds: optionalNumber(this.getNodeParameter('durationSeconds', i)),
						failure_confirmed: optionalBoolean(this.getNodeParameter('failureConfirmed', i)),
					});
					envelope = event.toJSON() as unknown as IDataObject;
					break;
				}
				case 'asset.hierarchy': {
					const event = new AssetHierarchy({
						...base,
						hierarchy_level: this.getNodeParameter('hierarchyLevel', i) as string,
						relationship_type: this.getNodeParameter('relationshipType', i) as string,
						parent_asset_id: (this.getNodeParameter('parentAssetId', i) as string) || undefined,
						asset_type: (this.getNodeParameter('assetType', i) as string) || undefined,
						manufacturer: (this.getNodeParameter('manufacturer', i) as string) || undefined,
						model: (this.getNodeParameter('assetModel', i) as string) || undefined,
						serial_number: (this.getNodeParameter('serialNumber', i) as string) || undefined,
						location: (this.getNodeParameter('location', i) as string) || undefined,
						is_active: optionalBoolean(this.getNodeParameter('isActive', i)),
					});
					envelope = event.toJSON() as unknown as IDataObject;
					break;
				}
				case 'sensor.registration': {
					const event = new SensorRegistration({
						...base,
						sensor_id: this.getNodeParameter('regSensorId', i) as string,
						registration_status: this.getNodeParameter('registrationStatus', i) as string,
					});
					envelope = event.toJSON() as unknown as IDataObject;
					break;
				}
				case 'maintenance.spare_part_usage': {
					const event = new SparePartUsage({
						...base,
						work_order_id: this.getNodeParameter('spareWoId', i) as string,
						spare_part_id: this.getNodeParameter('sparePartId', i) as string,
						quantity_used: this.getNodeParameter('quantityUsed', i) as number,
					});
					envelope = event.toJSON() as unknown as IDataObject;
					break;
				}
				case 'asset.state': {
					// For asset.state the timestamp IS the fact (IAES_SPEC.md, asset.state,
					// rule 2): it is never filled with the time of execution.
					// Only a non-blank string reaches the SDK: its builder fills a falsy
					// timestamp with the current time. An expression that yields a
					// number or an object is refused rather than guessed at.
					const raw: unknown = this.getNodeParameter('timestamp', i);
					if (typeof raw !== 'string' || raw.trim() === '') {
						throw new Error(
							'asset.state not emitted: set Timestamp to the instant of the transition, as an RFC 3339 string. ' +
								'This node never uses the time of execution, which would give a wrong down interval.',
						);
					}
					const timestamp = raw;
					const state = this.getNodeParameter('assetState', i) as string;
					// The down fields are shown, and read, only for a down state, and
					// up_mode only for an up state, as the form presents them.
					const down = state === 'down';
					const event = new AssetState({
						...base,
						timestamp,
						state,
						down_kind: down ? (this.getNodeParameter('downKind', i) as string) || undefined : undefined,
						down_cause: down ? (this.getNodeParameter('downCause', i) as string) || undefined : undefined,
						up_mode: state === 'up' ? (this.getNodeParameter('upMode', i) as string) || undefined : undefined,
						previous_state: (this.getNodeParameter('previousState', i) as string) || undefined,
						detail: (this.getNodeParameter('stateDetail', i) as string) || undefined,
						work_order_id: (this.getNodeParameter('stateWorkOrderId', i) as string) || undefined,
						reason: (this.getNodeParameter('stateReason', i) as string) || undefined,
					});
					envelope = event.toJSON() as unknown as IDataObject;
					// The type's rules live in the schema; the SDK's validate applies
					// them, and this node keeps no copy.
					try {
						validate(envelope);
					} catch (err) {
						if (!(err instanceof ValidationError)) throw err;
						const errors = err.errors && err.errors.length ? err.errors : [err.message];
						throw new Error(`asset.state not emitted, the event would be invalid: ${errors.join('; ')}`);
					}
					break;
				}
				default:
					throw new Error(`Unknown event type: ${eventType}`);
			}

			if (outputMode === 'passthrough') {
				results.push({
					json: { ...items[i].json, iaes_event: envelope },
				});
			} else {
				results.push({ json: envelope });
			}
		}

		return [results];
	}
}
