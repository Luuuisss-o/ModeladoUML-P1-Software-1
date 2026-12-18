// Formatting and the downloadable Markdown report. Pure logic: no React or DOM.
import { EFFORT_MULTIPLIERS, RATING_LABELS, SCALE_FACTORS } from "./cocomo.js";
import { LEVELS, TYPE_LABELS } from "./function-points.js";

export const formatNumber = (value, digits = 1) => Number(value || 0).toLocaleString("es", { minimumFractionDigits: digits, maximumFractionDigits: digits });
export const formatMoney = (value, currency) => `${Number(value || 0).toLocaleString("es", { maximumFractionDigits: 0 })} ${currency}`;

export const COUNTING_RULES = [
  "Cada clase es un archivo lógico interno (ALI). No hay archivos de interfaz externa porque el modelo no declara sistemas externos.",
  "Datos elementales (DET) de una clase = identificador + atributos propios + atributos heredados + una referencia por cada relación que no sea herencia.",
  "Registros (RET) = 1 + subclases directas + partes de composición.",
  "Cada clase suma las cinco operaciones que genera Spring: crear, actualizar y eliminar (entradas) y listar y obtener (consultas).",
  "Cada método UML es una entrada si devuelve void y una salida si devuelve un valor.",
  "Los endpoints aprobados en el chat se suman según su tipo; los pendientes no se cuentan hasta aprobarse.",
  "Complejidad y pesos según las tablas IFPUG; tamaño = puntos × líneas de Java por punto; esfuerzo y plazo según COCOMO II.2000.",
];

const row = (cells) => `| ${cells.join(" | ")} |`;

export function estimationReport(title, fp, estimate) {
  const { settings } = estimate, lines = [];
  lines.push(`# Estimación de esfuerzo: ${title || "Diagrama"}`, "", `Generado el ${new Date().toLocaleDateString("es")} a partir del diagrama de clases.`, "");
  lines.push("## Resumen", "", row(["Indicador", "Valor"]), row(["---", "---:"]));
  lines.push(row(["Puntos de función sin ajustar", String(fp.ufp)]), row(["Tamaño estimado", `${formatNumber(estimate.sloc, 0)} líneas de Java (${formatNumber(estimate.ksloc, 2)} KSLOC)`]));
  lines.push(row(["Esfuerzo", `${formatNumber(estimate.effort)} persona-mes (${formatNumber(estimate.hours, 0)} horas)`]), row(["Duración", `${formatNumber(estimate.duration)} meses`]));
  lines.push(row(["Equipo promedio", `${formatNumber(estimate.staff)} personas`]), row(["Costo", formatMoney(estimate.cost, settings.currency)]), "");
  if (estimate.belowCalibration) lines.push("> El tamaño es menor a 2 KSLOC: COCOMO II está calibrado con proyectos más grandes y el resultado es solo orientativo.", "");
  lines.push("## Puntos de función por tipo", "", row(["Tipo", "Cantidad", "Puntos"]), row(["---", "---:", "---:"]));
  for (const type of ["ILF", "EI", "EO", "EQ"]) lines.push(row([TYPE_LABELS[type], String(fp.counts[type]), String(fp.byType[type])]));
  lines.push(row(["**Total**", "", `**${fp.ufp}**`]), "");
  lines.push("## Archivos lógicos internos", "", row(["Clase", "DET", "RET", "Complejidad", "Puntos"]), row(["---", "---:", "---:", "---", "---:"]));
  for (const file of fp.files) lines.push(row([file.name, String(file.det), String(file.ret), LEVELS[file.level], String(file.points)]));
  lines.push("", "## Transacciones", "", row(["Operación", "Origen", "Tipo", "FTR", "DET", "Complejidad", "Puntos"]), row(["---", "---", "---", "---:", "---:", "---", "---:"]));
  for (const entry of fp.transactions) lines.push(row([entry.name, entry.origin, entry.type, String(entry.ftr), String(entry.det), LEVELS[entry.level], String(entry.points)]));
  lines.push("", "## Supuestos de COCOMO II", "", `- Líneas de Java por punto de función: ${settings.slocPerFp}`, `- Horas por persona-mes: ${settings.hoursPerMonth}`, `- Tarifa: ${settings.hourlyRate} ${settings.currency} por hora`);
  lines.push(`- Exponente de escala E = ${formatNumber(estimate.exponent, 4)} (suma de factores ${formatNumber(estimate.scaleSum, 2)})`, `- Producto de multiplicadores de esfuerzo = ${formatNumber(estimate.multipliers, 3)}`, "");
  lines.push(row(["Factor", "Valoración"]), row(["---", "---"]));
  for (const [key, factor] of Object.entries(SCALE_FACTORS)) lines.push(row([`${key} · ${factor.label}`, RATING_LABELS[settings.scaleFactors[key]]]));
  for (const [key, factor] of Object.entries(EFFORT_MULTIPLIERS)) lines.push(row([`${key} · ${factor.label}`, RATING_LABELS[settings.multipliers[key]]]));
  lines.push("", "## Reglas de conteo", "", ...COUNTING_RULES.map((rule) => `- ${rule}`), "");
  return lines.join("\n");
}
