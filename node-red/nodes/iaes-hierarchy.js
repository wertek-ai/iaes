/**
 * Builds asset.hierarchy: where an asset sits, and what it relates to.
 * Built with the SDK and validated with the SDK before it leaves; how the
 * message and the editor combine is in _builder.js.
 */
module.exports = function (RED) {
  const { AssetHierarchy } = require("@iaes/sdk");
  const { registerBuilder } = require("./_builder");

  registerBuilder(RED, {
    node: "iaes-hierarchy",
    eventType: "asset.hierarchy",
    Model: AssetHierarchy,
    // [data field, editor property (null: only the message carries it), how the editor writes it]
    fields: [
      ["hierarchy_level", "hierarchyLevel", "text"],
      ["relationship_type", "relationshipType", "text"],
      ["parent_asset_id", "parentAssetId", "text"],
      ["asset_type", "assetType", "text"],
      ["serial_number", "serialNumber", "text"],
      ["manufacturer", "manufacturer", "text"],
      ["model", "assetModel", "text"],
      ["location", "location", "text"],
      ["is_active", "isActive", "boolean"],
    ],
    status: (data) => data.hierarchy_level + " " + data.relationship_type,
  });
};
