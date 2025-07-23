// Outcome of putting a generated password into the field the generator was opened for.
// "no-target": no field was recorded (or it expired, or the frame is gone).
// "not-fillable": the recorded element is no longer a text field that can take a value.
// "failed": the request was malformed or the page did not answer in time.
export type InsertResult = "filled" | "not-fillable" | "no-target" | "failed";
