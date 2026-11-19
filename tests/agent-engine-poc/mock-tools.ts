/**
 * Synthetic Mock Tools for Engine-Neutral Legal Agent
 * TASK: EVII-AGENT-ENGINE-POC-01
 *
 * Implements two deterministic, strictly read-only synthetic mock tools:
 * 1. mock_statute_search: Search synthetic legal statutes.
 * 2. mock_court_calendar: Compute procedural deadlines using synthetic business days.
 *
 * ALL OUTPUTS CONTAIN EXPLICIT SYNTHETIC PROVENANCE MARKERS.
 * ZERO REAL EXTERNAL NETWORK, ZERO DATABASE, ZERO FILESYSTEM ACCESS.
 */

import { z } from "zod";
import type {
  AgentToolCategory,
  SyntheticProvenanceMarker,
} from "./contracts";

export interface MockToolDefinition<TArgs, TOutput> {
  readonly name: string;
  readonly description: string;
  readonly category: AgentToolCategory;
  readonly requiresHumanApproval: boolean;
  readonly schema: z.ZodType<TArgs>;
  readonly execute: (args: TArgs, now?: () => Date) => Promise<TOutput>;
}

// -------------------------------------------------------------
// 1. Tool: mock_statute_search
// -------------------------------------------------------------

export const mockStatuteSearchArgsSchema = z.object({
  jurisdiction: z.literal("PE", {
    message: "jurisdiction_must_be_PE",
  }),
  query: z.string().trim().min(2, "query_must_contain_at_least_2_characters").max(200),
  maxResults: z.number().int().min(1).max(10).optional().default(3),
});

export type MockStatuteSearchArgs = z.infer<typeof mockStatuteSearchArgsSchema>;

export interface SyntheticStatuteRecord {
  readonly statuteId: string;
  readonly codeName: string;
  readonly articleNumber: string;
  readonly title: string;
  readonly contentSnippet: string;
  readonly syntheticMarker: true;
}

export const syntheticProvenanceMarkerSchema = z.object({
  simulated: z.literal(true),
  database: z.string(),
  timestamp: z.string(),
  notice: z.string(),
});

export const syntheticStatuteRecordSchema = z.object({
  statuteId: z.string(),
  codeName: z.string(),
  articleNumber: z.string(),
  title: z.string(),
  contentSnippet: z.string(),
  syntheticMarker: z.literal(true),
});

export const mockStatuteSearchOutputSchema = z.object({
  query: z.string(),
  matchedCount: z.number(),
  records: z.array(syntheticStatuteRecordSchema),
  syntheticProvenance: syntheticProvenanceMarkerSchema,
});

export interface MockStatuteSearchOutput {
  readonly query: string;
  readonly matchedCount: number;
  readonly records: readonly SyntheticStatuteRecord[];
  readonly syntheticProvenance: SyntheticProvenanceMarker;
}

const SYNTHETIC_STATUTE_FIXTURES: readonly SyntheticStatuteRecord[] = [
  {
    statuteId: "PE-CC-ART-2001-1",
    codeName: "Código Civil del Perú (Simulación de Prueba)",
    articleNumber: "Artículo 2001, inciso 1",
    title: "Prescripción extintiva de la acción personal",
    contentSnippet:
      "Prescribe a los diez años la acción personal, la acción real que nace de una ejecutoria y la que dimana del fallo que recae en un procedimiento arbitral.",
    syntheticMarker: true,
  },
  {
    statuteId: "PE-CC-ART-1969",
    codeName: "Código Civil del Perú (Simulación de Prueba)",
    articleNumber: "Artículo 1969",
    title: "Indemnización por daño dolo o culpa",
    contentSnippet:
      "Aquel que por dolo o culpa causa un daño a otro está obligado a indemnizarlo.",
    syntheticMarker: true,
  },
  {
    statuteId: "PE-LPCL-ART-34",
    codeName: "Ley de Productividad y Competitividad Laboral (Simulación de Prueba)",
    articleNumber: "Artículo 34",
    title: "Despido arbitrario e indemnización",
    contentSnippet:
      "El despido del trabajador fundado en causa justa debe ser debidamente comprobado. Si el despido es arbitrario, el trabajador tiene derecho al pago de una indemnización.",
    syntheticMarker: true,
  },
];

export const mockStatuteSearchTool: MockToolDefinition<
  MockStatuteSearchArgs,
  MockStatuteSearchOutput
> = {
  name: "mock_statute_search",
  description: "Búsqueda sintética determinista de normas jurídicas (entorno de pruebas aislado)",
  category: "READ_ONLY",
  requiresHumanApproval: false,
  schema: mockStatuteSearchArgsSchema,
  execute: async (args, now = () => new Date()): Promise<MockStatuteSearchOutput> => {
    const normalizedQuery = args.query.toLowerCase();
    const matched = SYNTHETIC_STATUTE_FIXTURES.filter(
      (f) =>
        f.codeName.toLowerCase().includes(normalizedQuery) ||
        f.title.toLowerCase().includes(normalizedQuery) ||
        f.contentSnippet.toLowerCase().includes(normalizedQuery) ||
        f.articleNumber.toLowerCase().includes(normalizedQuery)
    ).slice(0, args.maxResults);

    return {
      query: args.query,
      matchedCount: matched.length,
      records: matched,
      syntheticProvenance: {
        simulated: true,
        database: "synthetic_mock_spij_fixtures",
        timestamp: now().toISOString(),
        notice: "Datos sintéticos de simulación para pruebas de arquitectura. No contiene valor legal vinculante.",
      },
    };
  },
};

// -------------------------------------------------------------
// 2. Tool: mock_court_calendar
// -------------------------------------------------------------

export function isValidIsoCalendarDate(val: string): boolean {
  if (typeof val !== "string") return false;
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(val);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) return false;
  if (month < 1 || month > 12) return false;
  if (day < 1 || day > 31) return false;

  const date = new Date(Date.UTC(year, month - 1, day));
  return (
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day
  );
}

export const mockCourtCalendarArgsSchema = z.object({
  jurisdiction: z.literal("PE", {
    message: "jurisdiction_must_be_PE",
  }),
  startDate: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, "startDate_must_be_YYYY_MM_DD")
    .refine(isValidIsoCalendarDate, {
      message: "startDate_must_be_a_valid_calendar_date",
    }),
  businessDays: z.number().int().min(1, "businessDays_must_be_at_least_1").max(365),
});

export type MockCourtCalendarArgs = z.infer<typeof mockCourtCalendarArgsSchema>;

export const mockCourtCalendarOutputSchema = z.object({
  startDate: z.string(),
  businessDaysRequested: z.number(),
  deadlineDate: z.string(),
  excludedWeekendsCount: z.number(),
  excludedHolidaysCount: z.number(),
  excludedDates: z.array(z.string()),
  syntheticProvenance: syntheticProvenanceMarkerSchema,
});

export interface MockCourtCalendarOutput {
  readonly startDate: string;
  readonly businessDaysRequested: number;
  readonly deadlineDate: string;
  readonly excludedWeekendsCount: number;
  readonly excludedHolidaysCount: number;
  readonly excludedDates: readonly string[];
  readonly syntheticProvenance: SyntheticProvenanceMarker;
}

const SYNTHETIC_HOLIDAYS_PE_2026: readonly string[] = [
  "2026-01-01",
  "2026-04-02",
  "2026-04-03",
  "2026-05-01",
  "2026-06-29",
  "2026-07-28",
  "2026-07-29",
  "2026-08-30",
  "2026-10-08",
  "2026-11-01",
  "2026-12-08",
  "2026-12-25",
];

export const mockCourtCalendarTool: MockToolDefinition<
  MockCourtCalendarArgs,
  MockCourtCalendarOutput
> = {
  name: "mock_court_calendar",
  description: "Cómputo determinista de plazos procesales en días hábiles (calendario judicial sintético)",
  category: "READ_ONLY",
  requiresHumanApproval: false,
  schema: mockCourtCalendarArgsSchema,
  execute: async (args, now = () => new Date()): Promise<MockCourtCalendarOutput> => {
    if (!isValidIsoCalendarDate(args.startDate)) {
      throw new Error(`invalid_calendar_date: '${args.startDate}' is not a valid calendar date`);
    }

    const parts = args.startDate.split("-").map(Number);
    const startYear = parts[0] ?? 2026;
    const startMonth = (parts[1] ?? 1) - 1;
    const startDay = parts[2] ?? 1;

    const current = new Date(Date.UTC(startYear, startMonth, startDay));
    if (isNaN(current.getTime())) {
      throw new Error("invalid_start_date");
    }

    let addedDays = 0;
    let weekendsCount = 0;
    let holidaysCount = 0;
    const excludedList: string[] = [];

    while (addedDays < args.businessDays) {
      current.setUTCDate(current.getUTCDate() + 1);
      const dayOfWeek = current.getUTCDay(); // 0 is Sunday, 6 is Saturday
      const dateStr = current.toISOString().slice(0, 10);

      if (dayOfWeek === 0 || dayOfWeek === 6) {
        weekendsCount++;
        excludedList.push(`${dateStr} (fin de semana)`);
      } else if (SYNTHETIC_HOLIDAYS_PE_2026.includes(dateStr)) {
        holidaysCount++;
        excludedList.push(`${dateStr} (feriado judicial sintético)`);
      } else {
        addedDays++;
      }
    }

    return {
      startDate: args.startDate,
      businessDaysRequested: args.businessDays,
      deadlineDate: current.toISOString().slice(0, 10),
      excludedWeekendsCount: weekendsCount,
      excludedHolidaysCount: holidaysCount,
      excludedDates: excludedList,
      syntheticProvenance: {
        simulated: true,
        database: "synthetic_court_calendar_fixtures",
        timestamp: now().toISOString(),
        notice: "Cómputo sintético de laboratorio. No reemplaza cómputos del Poder Judicial del Perú.",
      },
    };
  },
};
