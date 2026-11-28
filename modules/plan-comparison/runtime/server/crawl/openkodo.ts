import type { Model } from '../../app/types'

/**
 * OpenKodo (openkodo.dev) publishes its whole commercial state as public JSON
 * APIs — no key, no HTML to scrape:
 * - `GET /api/public/plans` — plan definitions (price, pool, rolling windows)
 *   plus `model_limits` / `model_limits_detail`: the per-model monthly cap in
 *   micro-dollars and the vendor's own requests-per-5-hours estimate, per plan.
 *   The payload's `models` array carries the same catalog objects as
 *   `GET /api/public/models`, so one fetch covers both.
 */

export interface OpenkodoCatalogModel {
  code: string
  name: string
  vendor: string | null
  contextWindow: number | null
  /** Catalog rates in dollars per 1M tokens (payload stores micro-dollars). */
  input: number | null
  output: number | null
  cacheRead: number | null
  cacheWrite: number | null
  offPeakInput: number | null
  offPeakOutput: number | null
  offPeakCacheRead: number | null
  vision: boolean
  reasoning: boolean
  isActive: boolean
}

/**
 * Per-model limits row of one plan (`model_limits_detail.<plan>[code]`):
 * the published monthly cap is a dollar value ("Monthly limit is the dollar
 * value of that model's allowance"), the request count the vendor's own
 * 5-hour estimate.
 */
export interface OpenkodoLimitRow {
  planCode: string
  code: string
  monthlyLimitUsd: number
  fiveHourRequests: number | null
}

/** Plan definition row (`plans[]` of the payload). */
export interface OpenkodoPlanRow {
  code: string
  name: string | null
  monthlyPriceUsd: number | null
  /** Included usage pool (`included_credits_micros`). */
  poolUsd: number | null
  fiveHourCapUsd: number | null
  weeklyCapUsd: number | null
}

export interface OpenkodoParsed {
  catalog: OpenkodoCatalogModel[]
  limits: OpenkodoLimitRow[]
  planMeta: OpenkodoPlanRow[]
}

const MICRO = 1e6

const VENDOR_LABELS: Record<string, string> = {
  anthropic: 'Anthropic',
  openai: 'OpenAI',
  deepseek: 'DeepSeek',
  qwen: 'Alibaba',
  glm: 'Z.ai',
  kimi: 'Moonshot AI',
  minimax: 'MiniMax',
  bytedance: 'ByteDance'
}

/** Vendor label for a provider slug; the slug itself when unpublished. */
export function openkodoVendor(provider: string | null): string | null {
  if (provider == null) return null
  return VENDOR_LABELS[provider] ?? provider
}

function num(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

/** Micro-dollars per 1M tokens → dollars per 1M tokens. */
function micros(value: unknown): number | null {
  const n = num(value)
  return n == null ? null : n / MICRO
}

function stringList(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : []
}

function parseCatalogModel(raw: unknown): OpenkodoCatalogModel | null {
  if (raw == null || typeof raw !== 'object') return null
  const record = raw as Record<string, unknown>
  const code = typeof record.code === 'string' ? record.code : ''
  if (code === '') return null
  const capabilities = stringList(record.capabilities)
  return {
    code,
    name: typeof record.name === 'string' && record.name !== '' ? record.name : code,
    vendor: openkodoVendor(typeof record.provider === 'string' ? record.provider : null),
    contextWindow: num(record.context_window),
    input: micros(record.input_price_micros_per_mtok),
    output: micros(record.output_price_micros_per_mtok),
    cacheRead: micros(record.cached_input_price_micros_per_mtok),
    cacheWrite: micros(record.cache_write_price_micros_per_mtok),
    offPeakInput: micros(record.offpeak_input_price_micros_per_mtok),
    offPeakOutput: micros(record.offpeak_output_price_micros_per_mtok),
    offPeakCacheRead: micros(record.offpeak_cached_input_price_micros_per_mtok),
    vision: capabilities.includes('vision'),
    reasoning: capabilities.includes('reasoning'),
    isActive: typeof record.is_active === 'boolean' ? record.is_active : true
  }
}

function parseLimitRow(planCode: string, code: string, raw: unknown): OpenkodoLimitRow | null {
  if (raw == null || typeof raw !== 'object') return null
  const record = raw as Record<string, unknown>
  const monthlyLimitUsd = micros(record.monthly_limit_micros)
  if (monthlyLimitUsd == null || monthlyLimitUsd <= 0) return null
  return {
    planCode,
    code,
    monthlyLimitUsd,
    fiveHourRequests: num(record.five_hour_requests)
  }
}

function parsePlanMeta(raw: unknown): OpenkodoPlanRow | null {
  if (raw == null || typeof raw !== 'object') return null
  const record = raw as Record<string, unknown>
  const code = typeof record.code === 'string' ? record.code : ''
  if (code === '') return null
  const price = num(record.price_cents)
  return {
    code,
    name: typeof record.name === 'string' ? record.name : null,
    monthlyPriceUsd: price == null ? null : price / 100,
    poolUsd: micros(record.included_credits_micros),
    fiveHourCapUsd: micros(record.credits_per_5h_micros),
    weeklyCapUsd: micros(record.credits_per_week_micros)
  }
}

export function parseOpenkodoPlans(json: string): OpenkodoParsed {
  const empty: OpenkodoParsed = { catalog: [], limits: [], planMeta: [] }
  if (json.trim() === '') return empty
  let parsed: unknown
  try {
    parsed = JSON.parse(json)
  } catch {
    return empty
  }
  if (parsed == null || typeof parsed !== 'object') return empty
  const record = parsed as Record<string, unknown>

  const catalog = Array.isArray(record.models)
    ? record.models.map(parseCatalogModel).filter((model): model is OpenkodoCatalogModel => model != null)
    : []

  const limits: OpenkodoLimitRow[] = []
  const detail = record.model_limits_detail
  if (detail != null && typeof detail === 'object') {
    for (const [planCode, perModel] of Object.entries(detail as Record<string, unknown>)) {
      if (perModel == null || typeof perModel !== 'object') continue
      for (const [code, value] of Object.entries(perModel as Record<string, unknown>)) {
        const row = parseLimitRow(planCode, code, value)
        if (row) limits.push(row)
      }
    }
  }

  const planMeta = Array.isArray(record.plans)
    ? record.plans.map(parsePlanMeta).filter((plan): plan is OpenkodoPlanRow => plan != null)
    : []

  return { catalog, limits, planMeta }
}

export const OPENKODO_MODEL_ALIASES: Record<string, string> = {
  'deepseek-v4.1-flash-1017': 'deepseek/deepseek-v4.1-flash'
}

/**
 * Catalog entry for an OpenKodo-only model: the gateway publishes rates,
 * context window and capabilities, so the row carries real metadata instead
 * of the `emptyModel` shell.
 */
export function openkodoCatalogEntry(id: string, model: OpenkodoCatalogModel): Model {
  const rates = {
    input: model.input,
    output: model.output,
    cacheRead: model.cacheRead,
    cacheWrite: model.cacheWrite
  }
  return {
    id,
    slug: id.split('/')[1] ?? id,
    name: model.name,
    vendor: model.vendor,
    category: null,
    contextWindow: model.contextWindow,
    reasoning: model.reasoning || null,
    vision: model.vision || null,
    inputCost: model.input,
    outputCost: model.output,
    cacheReadCost: model.cacheRead,
    cacheWriteCost: model.cacheWrite,
    tiers: [model.input != null || model.output != null ? { rates } : { rates: { input: null, output: null, cacheRead: null, cacheWrite: null } }],
    minPlanName: null,
    deal: null,
    caps: { text: true, vision: model.vision || null, reasoning: model.reasoning || null },
    intelligenceIndex: null,
    codingIndex: null,
    outputTokensPerSec: null,
    releaseDate: null,
    launchedAt: null,
    timeOfDay: null
  }
}
