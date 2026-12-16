/**
 * The microwave in a terminal: the same model as the browser lab, with Node as the hardware.
 *
 *   npm run example
 *
 * It cooks for three seconds, tries to open the door while cooking (refused), and
 * prints the controller's UML diagram and rules at the end.
 */
import { type ActionHandler, isFsmError, toMermaid, toTable } from "../index.js";
import { createMicrowave, type Hardware, openDoor, type Oven, start } from "./microwave.js";

const say =
  (line: string): ActionHandler<Oven> =>
  () =>
    console.log(`  hardware: ${line}`);

const terminal: Hardware = {
  heaterOn: say("heater on"),
  heaterOff: say("heater off"),
  doorOpened: say("door open"),
  doorClosed: say("door closed"),
  chamberLightOn: say("chamber light on"),
  chamberLightOff: say("chamber light off"),
  heatingLightOn: say("heating light on"),
  heatingLightOff: say("heating light off"),
  showTime: ({ context }) => console.log(`  display:  ${context.seconds}s at ${context.power}%`),
  startBeep: say("beep (start)"),
  stopBeep: say("beep (stop)"),
  doneBeep: say("beep beep beep (done)"),
};

/** Runs a short cooking session and explains each refusal in plain words. */
async function main(): Promise<void> {
  const oven = createMicrowave(terminal, { seconds: 3 });
  if (!oven.ok) return console.error(oven.error.message);
  const { controller } = oven.value;

  await controller.start();
  await controller.send(start);

  const refused = await controller.send(openDoor);
  if (!refused.ok && isFsmError(refused.error)) console.log(`refused: ${refused.error.message}`);

  await new Promise((resolve) => setTimeout(resolve, 3_500));
  console.log(`\nThe controller is now "${controller.snapshot().state.name}".\n`);
  console.log(toTable(controller.describe()));
  console.log(`\n${toMermaid(controller.describe())}`);
  await controller.stop();
}

void main();
