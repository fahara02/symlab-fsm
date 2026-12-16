/**
 * A machine's rules as a text table, one line each.
 *
 *   console.log(toTable(oven.describe()));
 */
import type { Description } from "./description.js";
import { triggerText } from "./label.js";

/** The rules as an aligned text table: FROM, EVENT, [GUARD], / EFFECTS, TO. */
export function toTable(machine: Description): string {
  const header = ["FROM", "EVENT", "GUARD", "EFFECTS", "TO"];
  const rows = machine.transitions.map((rule) => [
    rule.from.join(", "),
    triggerText(rule),
    rule.guard ?? "-",
    rule.effects.join(", ") || "-",
    rule.to ?? "(stays)",
  ]);
  const widths = header.map((title, column) =>
    Math.max(title.length, ...rows.map((row) => (row[column] ?? "").length)),
  );
  const line = (cells: readonly string[]): string =>
    cells
      .map((cell, column) => cell.padEnd(widths[column] ?? 0))
      .join("  ")
      .trimEnd();
  return [line(header), ...rows.map(line)].join("\n");
}
