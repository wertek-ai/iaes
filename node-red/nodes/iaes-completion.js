/**
 * Builds maintenance.completion: the work on a work order ended, and how.
 * Built with the SDK and validated with the SDK before it leaves; how the
 * message and the editor combine is in _builder.js.
 */
module.exports = function (RED) {
  const { MaintenanceCompletion } = require("@iaes/sdk");
  const { registerBuilder } = require("./_builder");

  registerBuilder(RED, {
    node: "iaes-completion",
    eventType: "maintenance.completion",
    Model: MaintenanceCompletion,
    // [data field, editor property (null: only the message carries it), how the editor writes it]
    fields: [
      ["work_order_id", "workOrderId", "text"],
      ["status", "completionStatus", "text"],
      ["actual_duration_seconds", "actualDurationSeconds", "number"],
      ["technician_id", "technicianId", "text"],
      ["checklist_completion_pct", "checklistCompletionPct", "number"],
      ["completion_notes", "completionNotes", "text"],
      ["spare_parts_count", "sparePartsCount", "number"],
      ["failure_confirmed", "failureConfirmed", "boolean"],
      ["failure_mode", "failureMode", "text"],
      ["iso_14224", null, "message"],
    ],
    status: (data) => data.status,
  });
};
