// COCOMO II.2000 post-architecture model (Boehm et al., 2000). Pure logic: no React or DOM.
export const RATINGS = ["VL", "L", "N", "H", "VH", "XH"];
export const RATING_LABELS = { VL: "Muy bajo", L: "Bajo", N: "Nominal", H: "Alto", VH: "Muy alto", XH: "Extra alto" };
export const CONSTANTS = { A: 2.94, B: 0.91, C: 3.67, D: 0.28 };

export const SCALE_FACTORS = {
  PREC: { label: "Precedentes", help: "¿El equipo ya construyó sistemas parecidos?", values: { VL: 6.2, L: 4.96, N: 3.72, H: 2.48, VH: 1.24, XH: 0 } },
  FLEX: { label: "Flexibilidad del desarrollo", help: "¿Qué tan rígidos son los requisitos y procesos?", values: { VL: 5.07, L: 4.05, N: 3.04, H: 2.03, VH: 1.01, XH: 0 } },
  RESL: { label: "Arquitectura y riesgos resueltos", help: "¿Cuánto del diseño y los riesgos ya está definido?", values: { VL: 7.07, L: 5.65, N: 4.24, H: 2.83, VH: 1.41, XH: 0 } },
  TEAM: { label: "Cohesión del equipo", help: "¿Qué tan bien se coordinan los interesados?", values: { VL: 5.48, L: 4.38, N: 3.29, H: 2.19, VH: 1.1, XH: 0 } },
  PMAT: { label: "Madurez del proceso", help: "Nivel CMMI del proceso de desarrollo.", values: { VL: 7.8, L: 6.24, N: 4.68, H: 3.12, VH: 1.56, XH: 0 } },
};

export const EFFORT_MULTIPLIERS = {
  RELY: { label: "Confiabilidad requerida", help: "Impacto de una falla del software.", values: { VL: 0.82, L: 0.92, N: 1, H: 1.1, VH: 1.26 } },
  CPLX: { label: "Complejidad del producto", help: "Lógica, cálculos y manejo de datos.", values: { VL: 0.73, L: 0.87, N: 1, H: 1.17, VH: 1.34, XH: 1.74 } },
  ACAP: { label: "Capacidad de los analistas", help: "Experiencia en análisis y diseño.", values: { VL: 1.42, L: 1.19, N: 1, H: 0.85, VH: 0.71 } },
  PCAP: { label: "Capacidad de los programadores", help: "Experiencia del equipo que programa.", values: { VL: 1.34, L: 1.15, N: 1, H: 0.88, VH: 0.76 } },
  TOOL: { label: "Uso de herramientas", help: "Generadores de código, IDE, CI. Esta plataforma genera el CRUD.", values: { VL: 1.17, L: 1.09, N: 1, H: 0.9, VH: 0.78 } },
  SCED: { label: "Restricción de plazo", help: "Bajo = plazo comprimido frente al nominal.", values: { VL: 1.43, L: 1.14, N: 1, H: 1, VH: 1 } },
};

// Java SLOC per unadjusted function point (QSM backfiring table used by COCOMO II).
export const DEFAULT_SETTINGS = {
  slocPerFp: 53,
  hoursPerMonth: 152,
  hourlyRate: 15,
  currency: "USD",
  scaleFactors: Object.fromEntries(Object.keys(SCALE_FACTORS).map((key) => [key, "N"])),
  multipliers: Object.fromEntries(Object.keys(EFFORT_MULTIPLIERS).map((key) => [key, "N"])),
};

const finite = (value, fallback, min = 0) => (Number.isFinite(Number(value)) && Number(value) > min ? Number(value) : fallback);

// Accepts partial or stale stored settings and returns a complete, valid object.
export function normalizeSettings(value = {}) {
  const raw = value && typeof value === "object" ? value : {};
  const pick = (table, stored) => Object.fromEntries(Object.entries(table).map(([key, factor]) => [key, factor.values[stored?.[key]] !== undefined ? stored[key] : "N"]));
  return {
    slocPerFp: finite(raw.slocPerFp, DEFAULT_SETTINGS.slocPerFp),
    hoursPerMonth: finite(raw.hoursPerMonth, DEFAULT_SETTINGS.hoursPerMonth),
    hourlyRate: Number.isFinite(Number(raw.hourlyRate)) && Number(raw.hourlyRate) >= 0 ? Number(raw.hourlyRate) : DEFAULT_SETTINGS.hourlyRate,
    currency: typeof raw.currency === "string" && raw.currency.trim() ? raw.currency.trim().slice(0, 8) : DEFAULT_SETTINGS.currency,
    scaleFactors: pick(SCALE_FACTORS, raw.scaleFactors),
    multipliers: pick(EFFORT_MULTIPLIERS, raw.multipliers),
  };
}

export function cocomoEstimate(ufp, value) {
  const settings = normalizeSettings(value);
  const sloc = Math.max(0, ufp) * settings.slocPerFp, ksloc = sloc / 1000;
  const scaleSum = Object.entries(settings.scaleFactors).reduce((sum, [key, rating]) => sum + SCALE_FACTORS[key].values[rating], 0);
  const exponent = CONSTANTS.B + 0.01 * scaleSum;
  const multipliers = Object.entries(settings.multipliers).filter(([key]) => key !== "SCED").reduce((product, [key, rating]) => product * EFFORT_MULTIPLIERS[key].values[rating], 1);
  const schedule = EFFORT_MULTIPLIERS.SCED.values[settings.multipliers.SCED];
  // Nominal-schedule effort drives the duration; SCED only adds effort.
  const nominalEffort = ksloc > 0 ? CONSTANTS.A * ksloc ** exponent * multipliers : 0;
  const effort = nominalEffort * schedule;
  const durationExponent = CONSTANTS.D + 0.2 * (exponent - CONSTANTS.B);
  const duration = nominalEffort > 0 ? CONSTANTS.C * nominalEffort ** durationExponent : 0;
  const hours = effort * settings.hoursPerMonth;
  return {
    settings, sloc, ksloc, scaleSum, exponent, multipliers: multipliers * schedule, effort, duration,
    staff: duration > 0 ? effort / duration : 0, hours, cost: hours * settings.hourlyRate,
    // COCOMO II is calibrated on projects from about 2 KSLOC; smaller models get a visible warning.
    belowCalibration: ksloc > 0 && ksloc < 2,
  };
}
