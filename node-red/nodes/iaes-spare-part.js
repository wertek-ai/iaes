/**
 * Builds maintenance.spare_part_usage: parts consumed on a work order.
 * Built with the SDK and validated with the SDK before it leaves; how the
 * message and the editor combine is in _builder.js.
 */
module.exports = function (RED) {
  const { SparePartUsage } = require("@iaes/sdk");
  const { registerBuilder } = require("./_builder");

  registerBuilder(RED, {
    node: "iaes-spare-part",
    eventType: "maintenance.spare_part_usage",
    Model: SparePartUsage,
    // [data field, editor property (null: only the message carries it), how the editor writes it]
    fields: [
      ["work_order_id", "workOrderId", "text"],
      ["spare_part_id", "sparePartId", "text"],
      ["quantity_used", "quantityUsed", "number"],
      ["part_number", "partNumber", "text"],
      ["part_name", "partName", "text"],
      ["unit_cost", "unitCost", "number"],
      ["currency", "currency", "text"],
      ["total_cost", "totalCost", "number"],
    ],
    status: (data) => data.quantity_used + " x " + data.spare_part_id,
  });
};
