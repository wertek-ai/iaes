/**
 * Builds sensor.registration: a sensor was discovered, registered, calibrated or decommissioned.
 * Built with the SDK and validated with the SDK before it leaves; how the
 * message and the editor combine is in _builder.js.
 */
module.exports = function (RED) {
  const { SensorRegistration } = require("@iaes/sdk");
  const { registerBuilder } = require("./_builder");

  registerBuilder(RED, {
    node: "iaes-sensor-registration",
    eventType: "sensor.registration",
    Model: SensorRegistration,
    // [data field, editor property (null: only the message carries it), how the editor writes it]
    fields: [
      ["sensor_id", "sensorId", "text"],
      ["registration_status", "registrationStatus", "text"],
      ["sensor_model", "sensorModel", "text"],
      ["device_serial", "deviceSerial", "text"],
      ["firmware_version", "firmwareVersion", "text"],
      ["measurement_capabilities", "measurementCapabilities", "list"],
      ["calibration_date", "calibrationDate", "text"],
      ["communication_protocol", "communicationProtocol", "text"],
    ],
    status: (data) => data.registration_status,
  });
};
