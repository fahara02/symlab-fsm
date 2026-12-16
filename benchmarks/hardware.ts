/**
 * Hardware that does nothing, so a benchmark measures the library and nothing else.
 */
import type { Hardware } from "../example/microwave.js";

const nothing = (): void => undefined;

/** Every microwave output, doing nothing. */
export const silentHardware: Hardware = {
  heaterOn: nothing,
  heaterOff: nothing,
  doorOpened: nothing,
  doorClosed: nothing,
  chamberLightOn: nothing,
  chamberLightOff: nothing,
  heatingLightOn: nothing,
  heatingLightOff: nothing,
  showTime: nothing,
  startBeep: nothing,
  stopBeep: nothing,
  doneBeep: nothing,
};
