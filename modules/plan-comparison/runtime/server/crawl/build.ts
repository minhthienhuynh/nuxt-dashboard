import type { Model, Plan, PlanLimits, PlanModelEstimate, PricingEntry } from '../../app/types'
import { computeEstimates, computeRowEstimates, round3 } from './estimates'
import type { ComputedEstimates, EstimateFractions } from './estimates'
import { mapOpenCodeModelRows, matchName } from './opencode'
import type { FlightEstimateRow, GoatEstimateRow } from './goat'
import type { PricingLimitsSection } from './ccpricing'
import type { OpenCodeEndpointRow, OpenCodeEstimateRow, OpenCodePricingRow } from './opencode'
import type { OpenDesignAllowanceRow, OpenDesignCatalogModel, OpenDesignMultiplierRow, OpenDesignUsageRow } from './opendesign'
import type { TokenHarborBoostRow, TokenHarborModel } from './tokenharbor'
import { TOKEN_HARBOR_AGENT_CAPS, TOKEN_HARBOR_MODEL_ALIASES, TOKEN_HARBOR_OFFICE_CAPS, TOKEN_HARBOR_REQUEST_SHAPE, isAgentPassModel, isOfficePassModel, tokenHarborRequestCost, tokenHarborVendor } from './tokenharbor'
import type { OpenkodoCatalogModel, OpenkodoLimitRow } from './openkodo'
import { OPENKODO_MODEL_ALIASES, openkodoCatalogEntry, openkodoRequestCostMicros } from './openkodo'
import { designCreditBaseline } from './opendesign'
import { familyReleaseDate, RELEASE_DATE_OVERRIDES } from './release-dates'
import { indexModelsDev, modelsDevReleaseDate } from './models-dev'
import { plans } from '../data/plans'

export interface BuildInput {
  goatModels: Model[]
  goatEstimates: GoatEstimateRow[]
  pricingSections: PricingLimitsSection[]
  goCreditsUsd: number | null
  goatFractions: EstimateFractions
  goEstimates: FlightEstimateRow[]
  goFractions: EstimateFractions
  openCodePricing: OpenCodePricingRow[]
  openCodeEstimates: OpenCodeEstimateRow[]
  openCodeEndpoints: OpenCodeEndpointRow[]
  /** Enriched model catalog from OpenCode REST API with full metadata. */
  openCodeCatalogModels?: Model[]
  openDesignAllowances: OpenDesignAllowanceRow[]
  openDesignModels: OpenDesignCatalogModel[]
  openDesignMultipliers: OpenDesignMultiplierRow[]
  /** Vendor's own request estimates from the "Coding Plan usage" table (Go). */
  openDesignUsage: OpenDesignUsageRow[]
  /** models.dev catalog JSON — release-date fallback of last resort. */
  modelsDevJson?: string
  tokenHarborModels: TokenHarborModel[]
  tokenHarborBoosts: TokenHarborBoostRow[]
  /** OpenKodo per-model limit rows, all plans (`planCode` splits go/pro). */
  openkodoLimits: OpenkodoLimitRow[]
  /** OpenKodo model catalog with rates (payload of the same public API). */
  openkodoCatalog: OpenkodoCatalogModel[]
  fetchedAt: string
  sourceUrls: {
    goat: string
    go: string
    pricingLimits: string
    openCodeGo: string
    /** Where the OpenDesign pool/plan table lives. */
    openDesignPricing: string
    /** Where the OpenDesign per-model rates live. */
    openDesignModels: string
    /** Where the OpenDesign credit multipliers live. */
    openDesignCredits: string
    /** TokenHarbor model catalogue (rates, vendor, intelligence index). */
    tokenHarborModels: string
    /** TokenHarbor pricing page — the Agent Pass widget's Model Boost badges. */
    tokenHarborPricing: string
    /** OpenKodo public plans API (limits, pool, windows, catalog). */
    openkodoPlans: string
  }
}

function planById(id: string): Plan {
  const plan = plans.find(p => p.id === id)
  if (!plan) throw new Error(`Unknown plan id: ${id}`)
  return plan
}

/**
 * Allowance row (coding credits + rolling windows) of a named OpenDesign plan,
 * or null when the page no longer lists it.
 */
export function allowanceFor(rows: OpenDesignAllowanceRow[], name: string): OpenDesignAllowanceRow | null {
  return rows.find(row => row.name.toLowerCase() === name.toLowerCase()) ?? null
}

interface EffectiveRates {
  input: number | null
  output: number | null
  cacheRead: number | null
}

/** Page-displayed rates: off-peak override when the model has time-of-day pricing, else tier-0. */
export function effectiveRates(model: Model): EffectiveRates {
  const tier0 = model.tiers[0]?.rates
  const offPeak = model.timeOfDay?.offPeak
  if (offPeak) {
    return {
      input: offPeak.input ?? tier0?.input ?? model.inputCost,
      output: offPeak.output ?? tier0?.output ?? model.outputCost,
      cacheRead: offPeak.cacheRead ?? tier0?.cacheRead ?? model.cacheReadCost
    }
  }
  return {
    input: tier0?.input ?? model.inputCost,
    output: tier0?.output ?? model.outputCost,
    cacheRead: tier0?.cacheRead ?? model.cacheReadCost
  }
}

function pricingEntriesForModel(
  model: Model,
  providerId: string,
  listRates: { input: number | null, output: number | null, cacheRead: number | null, cacheWrite: number | null } | null
): PricingEntry[] {
  const entries: PricingEntry[] = []
  // First entry is the list price the plan tables quote (Was column).
  if (listRates && (listRates.input != null || listRates.output != null)) {
    entries.push({
      provider_id: providerId,
      model_id: model.id,
      tier: 'standard',
      peak_utc_hours: null,
      input: listRates.input ?? 0,
      output: listRates.output ?? 0,
      cache_read: listRates.cacheRead ?? 0,
      cache_write: listRates.cacheWrite ?? null
    })
  }
  const effective = effectiveRates(model)
  if (effective.input != null || effective.output != null) {
    entries.push({
      provider_id: providerId,
      model_id: model.id,
      tier: model.timeOfDay ? 'off_peak' : 'standard',
      peak_utc_hours: null,
      input: effective.input ?? 0,
      output: effective.output ?? 0,
      cache_read: effective.cacheRead ?? 0,
      cache_write: model.tiers[0]?.rates.cacheWrite ?? model.cacheWriteCost ?? null
    })
  }
  return entries
}

/**
 * Rescales a published dollar window onto the plan's own credit baseline.
 * OpenDesign quotes its windows against the largest allocation ($18/5h and
 * $55/7d over $220), so a $60 pool makes them $4.91 and $15. `null` (no window
 * published) stays `null` — the card renders a dash rather than a fake dollar.
 */
function toCredit(value: number | null | undefined, scale: number): number | null {
  if (value == null) return null
  return Math.round(value * scale * 100) / 100
}

/** Minimal catalog entry for a model a plan funds but no catalog source lists. */
function emptyModel(id: string, name: string): Model {
  return {
    id,
    slug: id.split('/')[1] ?? id,
    name,
    vendor: null,
    category: null,
    contextWindow: null,
    reasoning: null,
    vision: null,
    inputCost: null,
    outputCost: null,
    cacheReadCost: null,
    cacheWriteCost: null,
    tiers: [],
    minPlanName: null,
    deal: null,
    caps: {},
    intelligenceIndex: null,
    codingIndex: null,
    outputTokensPerSec: null,
    releaseDate: null,
    launchedAt: null,
    timeOfDay: null
  }
}

/**
 * Catalog entry for a TokenHarbor-only model: the gateway publishes rates,
 * context window, vendor family and its own intelligence index, so the row
 * carries real metadata instead of the `emptyModel` shell.
 */
export function tokenHarborCatalogEntry(id: string, model: TokenHarborModel): Model {
  const rates = {
    input: model.priceIn,
    output: model.priceOut,
    cacheRead: model.cacheRead,
    cacheWrite: model.cacheWrite
  }
  const vision = model.inputModalities.includes('image')
  return {
    id,
    slug: id.split('/')[1] ?? id,
    name: model.label,
    vendor: tokenHarborVendor(model.family),
    category: null,
    contextWindow: model.contextWindow,
    reasoning: null,
    vision,
    inputCost: model.priceIn,
    outputCost: model.priceOut,
    cacheReadCost: model.cacheRead,
    cacheWriteCost: model.cacheWrite,
    tiers: [{ rates }],
    minPlanName: null,
    deal: null,
    caps: { text: true, vision },
    intelligenceIndex: model.intelligenceIndex,
    codingIndex: null,
    outputTokensPerSec: null,
    releaseDate: null,
    launchedAt: null,
    timeOfDay: null
  }
}

/** `DeepSeek V4.1 Flash Eco` → `deepseek-v4-1-flash-eco`. */
export function slugifyModelName(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')
}

function planModelRow(
  planId: string,
  modelId: string,
  budgetUsd: number | null,
  computed: ComputedEstimates | null,
  sourceUrl: string,
  fetchedAt: string
): PlanModelEstimate {
  return {
    plan_id: planId,
    model_id: modelId,
    monthly_credits_usd: budgetUsd ?? 0,
    estimates: computed ? { per_5h: computed.per5h, per_week: computed.perWeek, per_month: computed.perMonth } : null,
    sourceUrl,
    fetchedAt
  }
}

function estimateRow(
  planId: string,
  modelId: string,
  budgetUsd: number | null,
  rates: EffectiveRates & { vendor: string | null },
  limits: PlanLimits,
  sourceUrl: string,
  fetchedAt: string
): PlanModelEstimate {
  if (budgetUsd == null || budgetUsd <= 0) {
    return planModelRow(planId, modelId, budgetUsd, null, sourceUrl, fetchedAt)
  }
  const computed = computeEstimates(budgetUsd, rates, rates.vendor, limits)
  return planModelRow(planId, modelId, budgetUsd, computed, sourceUrl, fetchedAt)
}

function onCmdGo(model: Model): boolean {
  const min = (model.minPlanName ?? '').toLowerCase()
  return min === '' || min === 'go'
}

/** Dataset scope: only Go/GOAT models. Pro/Max premium rows are dropped. */
export function isGoGoatModel(model: Model): boolean {
  const min = (model.minPlanName ?? '').toLowerCase()
  return min === 'go' || min === 'goat'
}

/**
 * OC promo rows quote "Free" in every rate cell, which parses to null. Left in,
 * they borrow the plan's monthly credit as a phantom paid model on the charts —
 * the same class of row `isFreeModel` drops on the goat path. A published
 * monthly limit proves a real offering, so rows that have one are kept even
 * when their rate cells failed to parse (never drop a paid row silently).
 */
export function isFreeOcPricing(row: OpenCodePricingRow): boolean {
  return row.input == null && row.output == null && row.cacheRead == null && row.monthlyLimit == null
}

/**
 * CMD slugs dash-separate version dots (`deepseek-v4-1-flash`) while OpenCode
 * Model IDs keep them (`deepseek-v4.1-flash`) and drop the vendor prefix.
 * Compare with dots/dashes/underscores unified so the same model joins
 * instead of splitting into two rows.
 */
export function sameSlug(a: string, b: string): boolean {
  const norm = (s: string): string => s.toLowerCase().replace(/[._]+/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '')
  return norm(a) === norm(b)
}

/**
 * CMD encodes the plan variant in the id suffix (`tencent/hy3-paid`) while
 * OpenCode publishes the bare model id (`hy3`), so the id suffixes and the
 * display names ("Tencent Hy3" vs "Hy3") both miss and the row would split
 * into a metadata-less duplicate.
 */
const VARIANT_SUFFIX = /-(paid|free|exp|experimental|preview|latest|beta)$/

function withoutVariant(id: string): string {
  return id.replace(VARIANT_SUFFIX, '')
}

/**
 * Resolves a provider row (OpenCode endpoint id or OpenDesign panel id) to the
 * CMD catalog model id when it is the same model.
 */
export function resolveCatalogModelId(
  cmdModels: Model[],
  endpointId: string | null,
  displayName: string
): string | null {
  if (endpointId && cmdModels.some(m => m.id === endpointId)) return endpointId
  if (endpointId) {
    const bySlug = cmdModels.find(m => sameSlug(m.slug, endpointId) || sameSlug(m.id.split('/').pop() ?? '', endpointId))
    if (bySlug) return bySlug.id
    // Same id once the plan-variant qualifier is ignored on either side
    // (`hy3` ↔ `tencent/hy3-paid`). Only a unique match joins: when the
    // catalog holds several variants (`x-paid` and `x-free`) the endpoint id
    // is genuinely ambiguous, so the row keeps its own id instead of joining
    // the wrong variant.
    const bare = withoutVariant(endpointId)
    const variants = cmdModels.filter(m => sameSlug(withoutVariant(m.id.split('/').pop() ?? ''), bare))
    if (variants.length === 1) return variants[0]!.id
  }
  const byName = cmdModels.find(m => matchName(m.name) === matchName(displayName))
  if (byName) return byName.id
  return null
}

export interface BuiltDatabase {
  models: Model[]
  pricing: PricingEntry[]
  plan_models: PlanModelEstimate[]
}

/**
 * Dedupes rows by key, keeping the first occurrence. Pricing is emitted
 * list-price-first, so the surviving row is the list price the plan tables
 * quote; models resolve to one row per slug.
 */
export function dedupeBy<T>(rows: T[], keyOf: (row: T) => string): T[] {
  const seen = new Set<string>()
  return rows.filter((row) => {
    const key = keyOf(row)
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}

export function buildDatabase(input: BuildInput): BuiltDatabase {
  const goatPlan = planById('cmd-goat')
  const goPlan = planById('cmd-go')
  const ocPlan = planById('oc-go')
  const odPlan = planById('od-go')

  const estimateByName = new Map(input.goatEstimates.map(e => [matchName(e.name), e]))
  const goEstimateByName = new Map(input.goEstimates.map(e => [matchName(e.name), e]))
  const listBySlug = new Map(input.pricingSections.map(s => [s.slug, s.rates]))
  const ocEstimateByName = new Map(input.openCodeEstimates.map(e => [matchName(e.name), e]))

  const models: Model[] = input.goatModels.filter(isGoGoatModel)
  const pricing: PricingEntry[] = []
  const planModels: PlanModelEstimate[] = []
  const seenIds = new Set(models.map(m => m.id))

  for (const model of models) {
    pricing.push(...pricingEntriesForModel(model, 'command-code', listBySlug.get(model.slug) ?? null))
    const rates = { ...effectiveRates(model), vendor: model.vendor }
    const estimate = estimateByName.get(matchName(model.name))
    // Script path: the estimate row carries its own rates/shape/fractions.
    // Models missing from the estimates table fall back to derived math.
    const goatComputed = estimate?.budgetUsd != null
      ? computeRowEstimates(estimate.budgetUsd, {
          rates: estimate.rates,
          shape: estimate.shape,
          timeOfDay: estimate.timeOfDay
        }, model.vendor, input.goatFractions)
      : computeEstimates(goatPlan.monthly_credit_usd, rates, model.vendor, goatPlan.limits)
    const goatBudget = estimate?.budgetUsd ?? goatPlan.monthly_credit_usd
    planModels.push(planModelRow('cmd-goat', model.id, goatBudget, goatComputed, input.sourceUrls.goat, input.fetchedAt))
    if (onCmdGo(model)) {
      // Script path: the Go estimates table publishes per-model budgets with
      // its own rates/shape/fractions. Those budgets are one shared $10 pool's
      // per-model allocation (docs/plans/go), so they stay usage values, not
      // separate grants.
      // Models missing from that table fall back to the legacy flat-budget math.
      // A row whose rates fail to parse keeps its budget with null estimates
      // (mirrors estimateRow: null estimates are filtered from the log chart).
      const goEstimate = goEstimateByName.get(matchName(model.name))
      const goBudget = goEstimate?.budgetUsd ?? input.goCreditsUsd ?? goPlan.monthly_credit_usd
      if (goEstimate?.budgetUsd != null) {
        const goComputed = computeRowEstimates(goEstimate.budgetUsd, {
          rates: goEstimate.rates,
          shape: goEstimate.shape,
          timeOfDay: goEstimate.timeOfDay
        }, model.vendor, input.goFractions)
        planModels.push(planModelRow('cmd-go', model.id, goBudget, goComputed, input.sourceUrls.go, input.fetchedAt))
      } else {
        planModels.push(estimateRow('cmd-go', model.id, goBudget, rates, goPlan.limits, input.sourceUrls.go, input.fetchedAt))
      }
    }
  }

  const ocIdByName = new Map(input.openCodeEndpoints.map(e => [matchName(e.name), e.modelId]))
  // The full catalog, including Pro/Max rows the plan scope drops. OC funds
  // some of those models on Go (Gemini 4 Argon is Pro on CMD), and the catalog
  // entry is the only source for their vendor/context/tooltip metadata.
  const catalogById = new Map(input.goatModels.map(model => [model.id, model]))
  // Union of all OC table keys: rows with an endpoint Model ID use it,
  // otherwise a deterministic `opencode/<slug>` id keeps the three OC
  // tables joinable with each other.
  const ocKeys = new Set([
    ...input.openCodePricing.map(p => matchName(p.name)),
    ...input.openCodeEstimates.map(e => matchName(e.name)),
    ...ocIdByName.keys()
  ])
  const ocNameByKey = new Map<string, string>()
  for (const p of input.openCodePricing) ocNameByKey.set(matchName(p.name), p.name)
  for (const e of input.openCodeEndpoints) ocNameByKey.set(matchName(e.name), e.name)
  const ocIdFor = (key: string): string =>
    ocIdByName.get(key) ?? `opencode/${key.replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')}`

  for (const key of ocKeys) {
    const displayName = ocNameByKey.get(key) ?? input.openCodePricing.find(p => matchName(p.name) === key)?.name ?? key
    const endpointId = ocIdByName.get(key) ?? null
    // Same model as a CMD row → reuse the CMD id so pricing/estimates join
    // instead of splitting into a duplicate model row. Models outside the
    // Go/GOAT scope (Pro/Max) still join here for their metadata; the CMD plan
    // loops above never emit rows for them.
    const modelId = resolveCatalogModelId(models, endpointId, displayName)
      ?? resolveCatalogModelId(input.goatModels, endpointId, displayName)
      ?? ocIdFor(key)
    const priceRows = input.openCodePricing.filter(p => matchName(p.name) === key)
    const price = priceRows[0]
    // Free promo rows never enter the dataset (mirrors goat isFreeModel).
    if (price && isFreeOcPricing(price)) continue
    const estimate = ocEstimateByName.get(key)
    for (const row of priceRows) {
      pricing.push({
        provider_id: 'opencode',
        model_id: modelId,
        tier: row.tier,
        peak_utc_hours: null,
        input: row.input ?? 0,
        output: row.output ?? 0,
        cache_read: row.cacheRead ?? 0,
        cache_write: row.cacheWrite ?? null
      })
    }
    const budget = price?.monthlyLimit ?? ocPlan.monthly_credit_usd
    // Partial published rows are treated as no data: a 0 would corrupt the
    // log-scale dot chart, which only filters null.
    if (estimate?.perMonth != null && estimate.per5h != null && estimate.perWeek != null) {
      planModels.push({
        plan_id: 'oc-go',
        model_id: modelId,
        monthly_credits_usd: budget,
        estimates: { per_5h: estimate.per5h, per_week: estimate.perWeek, per_month: estimate.perMonth },
        sourceUrl: input.sourceUrls.openCodeGo,
        fetchedAt: input.fetchedAt
      })
    } else {
      const rowVendor = models.find(m => m.id === modelId)?.vendor
        ?? input.openCodeCatalogModels?.find(m => m.id === modelId || matchName(m.name) === key)?.vendor
        ?? null
      planModels.push(estimateRow('oc-go', modelId, budget, {
        input: price?.input ?? null,
        output: price?.output ?? null,
        cacheRead: price?.cacheRead ?? null,
        vendor: rowVendor
      }, ocPlan.limits, input.sourceUrls.openCodeGo, input.fetchedAt))
    }
    if (!seenIds.has(modelId)) {
      seenIds.add(modelId)
      const catalogModel = catalogById.get(modelId)
      if (catalogModel) {
        // Resolved against the full catalog (Pro/Max scope): keep the entry's
        // metadata instead of degrading it to an OC-only shell.
        models.push(catalogModel)
      } else {
        const ocCatalogEntry = input.openCodeCatalogModels?.find(m =>
          m.id === modelId || matchName(m.name) === key || (endpointId && m.id === endpointId)
        )
        if (ocCatalogEntry) {
          models.push({
            ...ocCatalogEntry,
            id: modelId,
            name: displayName
          })
        } else {
          const [ocModel] = mapOpenCodeModelRows({
            pricing: price ? [price] : [],
            endpoints: [],
            idFor: () => modelId,
            nameFor: () => displayName
          })
          if (ocModel) models.push(ocModel)
        }
      }
    }
  }

  // OpenDesign Go is a gateway plan: one shared monthly pool funds every
  // eligible model, so each row carries the pool as its credit ("if this model
  // used all of it") and requests are derived from OpenDesign's own rates for
  // that model. Credits and windows come from the live allowance table, with the
  // static plan as fallback (same pattern as cmd-go's `goCreditsUsd`).
  // The allowance table's "$220" is the largest per-model allocation, not the
  // pool: every published usage row is `baseline ÷ multiplier`, and that
  // baseline ($60 live) is the credit one model can draw. Take it from the
  // vendor's own numbers, else the static plan, and read the published windows
  // on the same scale ($55/7d and $18/5h are quoted on the $220 allocation).
  const odAllowance = allowanceFor(input.openDesignAllowances, 'Go')
  const odCredits = designCreditBaseline(input.openDesignUsage, input.openDesignMultipliers)
    ?? odPlan.monthly_credit_usd
  const odScale = odAllowance?.codingCredits ? odCredits / odAllowance.codingCredits : 1
  const odLimits: PlanLimits = {
    '5h': toCredit(odAllowance?.fiveHourWindow ?? odPlan.limits['5h'], odScale),
    'weekly': toCredit(odAllowance?.weeklyWindow ?? odPlan.limits.weekly, odScale),
    'monthly': odCredits
  }
  // Credits spent = model usage × multiplier, so the pool buys `pool / multiplier`
  // dollars of that model's usage, comparable to the per-model credits the other
  // plans grant.

  // Pricing: every catalog-listed OpenDesign model that publishes rates.
  const odRateByName = new Map(input.openDesignModels.map(row => [matchName(row.name), row]))
  for (const od of input.openDesignModels) {
    // A panel with no catalog card is a legacy rate card, not an offering the
    // page sells: skip it whole (no pricing entry, no row).
    if (od.plans.length === 0) continue
    const modelId = resolveCatalogModelId(models, od.id, od.name)
    if (!modelId) continue
    for (const [index, tier] of od.tiers.entries()) {
      // A panel whose rate table failed to render must not publish $0 rates.
      if (tier.input == null && tier.output == null) continue
      pricing.push({
        provider_id: 'open-design',
        model_id: modelId,
        // OpenDesign publishes input-length tiers; `PricingEntry` has no
        // context-tier field, so the first (cheapest) tier is `standard` and
        // the wider ones `extended`. Reference data only: no consumer reads
        // `tier` (it preserves entry order for the price sort).
        tier: index === 0 ? 'standard' : 'extended',
        peak_utc_hours: null,
        input: tier.input ?? 0,
        output: tier.output ?? 0,
        cache_read: tier.cacheRead ?? 0,
        cache_write: tier.cacheWrite
      })
    }
  }

  // Rows: membership is the Design Plan model list from the credits page, which
  // is what Go funds — MiniMax M3.1 Flash and DeepSeek V4.1 Flash Eco are in it
  // but have no /models panel, so a panel-driven loop missed them. A model with
  // no published rates still gets its credit row; its estimates stay null
  // rather than borrowing another provider's prices.
  // The vendor publishes its own request estimate per model on the pricing page
  // ("Coding Plan usage", Go column) — the same way Command Code and OpenCode Go
  // publish theirs. Those numbers win over the repo's derivation; the repo
  // profile stays the fallback for a model the table does not quote.
  const odUsageByName = new Map(input.openDesignUsage.map(row => [matchName(row.name), row]))
  const odWindow = { '5h': odLimits['5h'], 'monthly': odLimits.monthly }
  for (const odModelRow of input.openDesignMultipliers) {
    const key = matchName(odModelRow.name)
    const od = odRateByName.get(key)
    const publishedPerWeek = odUsageByName.get(key)?.requestsPerWeek ?? null
    let modelId = resolveCatalogModelId(models, od?.id ?? null, odModelRow.name)
    if (!modelId) {
      modelId = `open-design/${slugifyModelName(odModelRow.name)}`
      if (!seenIds.has(modelId)) {
        seenIds.add(modelId)
        models.push(emptyModel(modelId, odModelRow.name))
      }
    }
    const base = od?.tiers[0]
    // The vendor publishes a monthly usage value per model ($60 baseline on Go,
    // scaled by the model's credit multiplier). Prefer it: it is the number on
    // their table, so a reader can check it. `pool ÷ multiplier` — the value the
    // pool *would* buy — stays as the fallback for a model they do not quote
    // (e.g. Eco's row is quoted, so $220, not $814.81).
    const publishedUsage = odUsageByName.get(key)?.monthlyUsageUsd ?? null
    const credit = publishedUsage ?? Math.round((odCredits / odModelRow.multiplier) * 100) / 100
    // A published request count is a 7-day figure; the plan splits its month
    // into four 7-day windows (the weekly cap is a quarter of the monthly one),
    // so the month is four of them and the 5-hour estimate keeps the window's
    // share of the month.
    const published = publishedPerWeek == null
      ? null
      : {
          perWeek: round3(publishedPerWeek),
          perMonth: round3(publishedPerWeek * 4),
          per5h: odWindow['5h'] == null ? null : round3(publishedPerWeek * 4 * (odWindow['5h'] / odWindow.monthly))
        }
    const row = published
      ? planModelRow('od-go', modelId, credit, published, input.sourceUrls.openDesignPricing, input.fetchedAt)
      : estimateRow('od-go', modelId, credit, {
          input: base?.input ?? null,
          output: base?.output ?? null,
          cacheRead: base?.cacheRead ?? null,
          vendor: models.find(m => m.id === modelId)?.vendor ?? null
        }, odLimits, input.sourceUrls.openDesignPricing, input.fetchedAt)
    // The credit comes from the plan table (pricing page), the multiplier from
    // the credits page and the rates from the model catalog: one `sourceUrl`
    // cannot stand for all three.
    planModels.push({
      ...row,
      note: `Pool ${odCredits}/mo at ${odModelRow.multiplier}× from ${input.sourceUrls.openDesignCredits}; ${
        publishedUsage != null
          ? `monthly usage $${publishedUsage} and requests from the vendor's Coding Plan usage table (Go column) on ${input.sourceUrls.openDesignPricing}`
          : published
            ? `requests from the vendor's Coding Plan usage table (Go column) on ${input.sourceUrls.openDesignPricing}`
            : od ? `rates from ${input.sourceUrls.openDesignModels}` : 'no published rates'
      }`
    })
  }

  // TokenHarbor passes (Agent, Office): each plan funds a published *rule*
  // (docs) applied to the gateway's public catalogue (models page), so
  // membership is derived rather than copied off a table. Each eligible row
  // carries that pass's pool as its credit — stretched by its Model Boost —
  // and requests come from TokenHarbor's own published profile (10K input,
  // 8K of it cached, + 1K output), which is the basis of the vendor's
  // "estimated requests" widget.
  const thBoostByName = new Map(input.tokenHarborBoosts.map(row => [matchName(row.name), row]))
  const thPasses = [
    { planId: 'th-agent', passName: 'Agent Pass', caps: TOKEN_HARBOR_AGENT_CAPS, isPassModel: isAgentPassModel },
    { planId: 'th-office', passName: 'Office Pass', caps: TOKEN_HARBOR_OFFICE_CAPS, isPassModel: isOfficePassModel }
  ] as const
  for (const pass of thPasses) {
    const passPlan = planById(pass.planId)
    const weeklyFraction = passPlan.limits.weekly == null ? null : passPlan.limits.weekly / passPlan.limits.monthly
    for (const gatewayModel of input.tokenHarborModels) {
      if (!pass.isPassModel(gatewayModel)) continue
      const boost = thBoostByName.get(matchName(gatewayModel.label))
      // A badge whose title calls it a promo is already priced into the
      // published rate (the promo *is* the price difference), so only a standing
      // Model Boost stretches the pool.
      const multiple = boost && !boost.promo ? boost.multiple : 1
      // TokenHarbor's own id can be a dated pin of a catalog model (`-1017`) —
      // resolve through the alias so the row joins that model, not a duplicate.
      const lookupId = TOKEN_HARBOR_MODEL_ALIASES[gatewayModel.id] ?? gatewayModel.id
      const catalogModel = models.find(m => sameSlug(m.id.split('/').pop() ?? '', lookupId) || sameSlug(m.slug, lookupId))
        ?? input.goatModels.find(m => m.id === lookupId || sameSlug(m.slug, lookupId))
      // Same model as a CMD row (in or outside the Go/GOAT scope) → reuse that id
      // so pricing/metadata join instead of splitting into a duplicate model.
      const modelId = resolveCatalogModelId(models, lookupId, gatewayModel.label)
        ?? resolveCatalogModelId(input.goatModels, lookupId, gatewayModel.label)
        ?? `tokenharbor/${slugifyModelName(lookupId)}`
      if (!catalogModel && !seenIds.has(modelId)) {
        seenIds.add(modelId)
        models.push(tokenHarborCatalogEntry(modelId, gatewayModel))
      }
      const vendor = catalogModel?.vendor ?? tokenHarborVendor(gatewayModel.family)
      pricing.push({
        provider_id: 'tokenharbor',
        model_id: modelId,
        // One flat published rate per model; the pass does not price per context
        // tier and TokenHarbor publishes no peak/off-peak split.
        tier: 'standard',
        peak_utc_hours: null,
        input: gatewayModel.priceIn ?? 0,
        output: gatewayModel.priceOut ?? 0,
        cache_read: gatewayModel.cacheRead ?? 0,
        cache_write: gatewayModel.cacheWrite
      })
      // "A boosted model is billed against the same Pass allowance at a reduced
      // rate, which lets that allowance go further on it" — so the pool buys
      // `pool × boost` dollars of that model's usage, which is exactly the
      // "$10 included usage / up to $20 of usage value" the pass advertises.
      const credits = passPlan.monthly_credit_usd * multiple
      const rowEstimates = computeRowEstimates(credits, {
        rates: { inputCost: gatewayModel.priceIn, outputCost: gatewayModel.priceOut, cacheReadCost: gatewayModel.cacheRead },
        shape: { ...TOKEN_HARBOR_REQUEST_SHAPE },
        timeOfDay: null
      }, vendor, { fiveHour: null, weekly: weeklyFraction })
      planModels.push({
        plan_id: pass.planId,
        model_id: modelId,
        monthly_credits_usd: credits,
        estimates: rowEstimates ? { per_5h: rowEstimates.per5h, per_week: rowEstimates.perWeek, per_month: rowEstimates.perMonth } : null,
        sourceUrl: input.sourceUrls.tokenHarborPricing,
        fetchedAt: input.fetchedAt,
        note: `${pass.passName} rule (≤ $${pass.caps.input} in / $${pass.caps.output} out per 1M, plus by-name${pass.planId === 'th-office' ? ', including everything the Agent Pass funds' : ''}) from https://tokenharbor.ai/docs/billing/subscription; rates from ${input.sourceUrls.tokenHarborModels}; request profile 10K in (8K cache) + 1K out = $${(tokenHarborRequestCost(gatewayModel) ?? 0).toFixed(6)}/req${multiple > 1 ? `; Model Boost ${multiple}×` : ''}${boost?.promo ? '; promo multiplier not applied (promo is in the published rate)' : ''}`
      })
    }
  }

  // OpenKodo Go: one shared monthly pool ($100) every model draws on, with a
  // published per-model monthly cap on top (docs/billing: "Per-model caps
  // apply on top of the balance ... No per-model cap exceeds the plan's own
  // pool"), so each row carries the published cap as the usage value this pool
  // funds on that model — the same shape as the other pool plans. The caps and
  // the catalog rates come straight from the vendor's public plans API.
  //
  // Requests: the vendor's pricing page derives its published request table
  // from the "Estimate your month" calculator (user decision 2026-11-30,
  // replacing the previous "five_hour_requests verbatim" rule): one request =
  // 100K input (90% cache reads) + 500 output, off-peak rates preferred —
  // `openkodoRequestCostMicros()` mirrors the page's formula exactly, and the
  // per-window figures are the window's own cap divided by that cost. This
  // matches the page's displayed table digit for digit (verified 2026-11-30:
  // deepseek economy 15,096 · flash-1017 12,077 · haiku-5-5 11,627 ·
  // glm-5.3 631 per 5h = floor($25 / cost)). The payload's legacy
  // `five_hour_requests` field is NOT used anymore: it still carries the old
  // hand-assembled table (deepseek 56,400, anchored to OpenCode's numbers ×
  // per-model factors) that the vendor's own pricing page no longer displays,
  // so the two published sources contradict each other and the page — what a
  // reader actually compares against — wins.
  if (input.openkodoLimits.length > 0) {
    const okPlan = planById('ok-go')
    const okCatalogByCode = new Map(input.openkodoCatalog.map(model => [model.code, model]))
    const okPricedIds = new Set<string>()
    for (const limitRow of input.openkodoLimits) {
      // Only the plan under comparison; the pro rows are skipped.
      if (limitRow.planCode !== 'go') continue
      const catalogModel = okCatalogByCode.get(limitRow.code)
      // Membership = the vendor's live catalog: a limits code they dropped
      // from the catalog (old snapshot pins) or marked inactive no longer
      // exists as an offering, so it gets no row at all.
      if (!catalogModel || !catalogModel.isActive) continue
      const lookupId = OPENKODO_MODEL_ALIASES[limitRow.code] ?? limitRow.code
      const displayName = catalogModel.name
      // Dated snapshot pins (`-1017`) and bare catalog codes join the CMD
      // catalog model; what remains is an OpenKodo-only model.
      const modelId = resolveCatalogModelId(models, lookupId, displayName)
        ?? resolveCatalogModelId(input.goatModels, lookupId, displayName)
        ?? `openkodo/${slugifyModelName(limitRow.code)}`
      if (!seenIds.has(modelId)) {
        seenIds.add(modelId)
        // A model resolved against the FULL CMD catalog (Pro/Max scope) keeps
        // that entry's metadata (releaseDate, codingIndex, speed, category)
        // instead of degrading it to an OpenKodo-only shell — same rule the
        // OpenCode path applies.
        const cmdEntry = input.goatModels.find(model => model.id === modelId)
        models.push(cmdEntry ?? openkodoCatalogEntry(modelId, catalogModel))
      }
      // One pricing pair per resolved model id: an alias join or a repeated
      // code must not push a second row (dedupeBy is the final backstop).
      if (!okPricedIds.has(modelId) && (catalogModel.input != null || catalogModel.output != null)) {
        okPricedIds.add(modelId)
        pricing.push({
          provider_id: 'openkodo',
          model_id: modelId,
          tier: 'standard',
          peak_utc_hours: null,
          input: catalogModel.input ?? 0,
          output: catalogModel.output ?? 0,
          cache_read: catalogModel.cacheRead ?? 0,
          cache_write: catalogModel.cacheWrite
        })
        // A model with an off-peak window publishes both rates side by side
        // (DeepSeek); the schedule itself is not published, so the second
        // tier is reference data like the catalog's "peak rate underneath".
        if ((catalogModel.offPeakInput ?? 0) > 0 || (catalogModel.offPeakOutput ?? 0) > 0) {
          pricing.push({
            provider_id: 'openkodo',
            model_id: modelId,
            tier: 'off_peak',
            peak_utc_hours: null,
            input: catalogModel.offPeakInput ?? 0,
            output: catalogModel.offPeakOutput ?? 0,
            cache_read: catalogModel.offPeakCacheRead ?? catalogModel.cacheRead ?? 0,
            cache_write: catalogModel.cacheWrite
          })
        }
      }
      // The pricing page's calculator-derived request estimate (see the block
      // comment above): each window = its own cap ÷ the per-request cost, so
      // per_5h/per_week/per_month stay on one basis — the page's — instead of
      // the stale legacy `five_hour_requests` field. The 5h figure gates the
      // whole estimate (it is the smallest window and the chart's log-scale
      // dot plot loops `for (let t = lo; t <= hi;)` over these values — a 0
      // from a cost above the 5h cap would make `Math.log10(0)` = -Infinity
      // and spin that loop forever); with monthly ≥ 5h cap, per_5h > 0 keeps
      // per_month > 0 too.
      const requestCost = openkodoRequestCostMicros(catalogModel)
      const per5h = requestCost != null && requestCost > 0 && okPlan.limits['5h'] != null
        ? Math.floor(okPlan.limits['5h'] * 1e6 / requestCost)
        : 0
      const publishedEstimates = per5h > 0
        ? {
            per5h,
            perWeek: okPlan.limits.weekly == null ? null : Math.floor(okPlan.limits.weekly * 1e6 / requestCost!),
            perMonth: Math.floor(okPlan.limits.monthly * 1e6 / requestCost!)
          }
        : null
      planModels.push({
        plan_id: 'ok-go',
        model_id: modelId,
        monthly_credits_usd: limitRow.monthlyLimitUsd,
        estimates: publishedEstimates
          ? { per_5h: publishedEstimates.per5h, per_week: publishedEstimates.perWeek, per_month: publishedEstimates.perMonth }
          : null,
        sourceUrl: input.sourceUrls.openkodoPlans,
        fetchedAt: input.fetchedAt,
        note: `Synced ${input.fetchedAt.slice(0, 10)} from ${input.sourceUrls.openkodoPlans} — monthly limit $${limitRow.monthlyLimitUsd} is the published per-model cap; requests = the pricing page's calculator shape (100K input, 90% cache reads, 500 output, off-peak rates preferred) over the plan window caps ($${okPlan.limits['5h']}/5h · $${okPlan.limits.weekly}/7d · $${okPlan.limits.monthly}/mo), matching the page's published table; the payload's legacy five_hour_requests field is stale and unused`
      })
    }
  }

  // Release dates CC's payload leaves unset, in order of trust. Every step only
  // fills `null`, so a date CC publishes is never replaced:
  // 1. the overrides in release-dates.ts — only the models whose live data is
  //    wrong or missing (each entry carries its evidence),
  // 2. models.dev queried live (models-dev.ts), so a model added between audits
  //    is dated from its first crawl,
  // 3. the family date: a variant models.dev does not carry (`-ultrafast`,
  //    `-eco`) reads its base model's date from this same payload, instead of a
  //    hand-maintained copy of that date.
  const modelsDevIndex = indexModelsDev(input.modelsDevJson ?? '')
  const dated = models.map((model) => {
    if (model.releaseDate != null) return model
    const override = RELEASE_DATE_OVERRIDES[model.id]
    if (override) return { ...model, releaseDate: override }
    const fromModelsDev = modelsDevReleaseDate(modelsDevIndex, [model.slug, model.name, model.id])
    return fromModelsDev ? { ...model, releaseDate: fromModelsDev } : model
  })
  const withReleaseDates = dated.map((model) => {
    if (model.releaseDate != null) return model
    const family = familyReleaseDate(model, dated)
    return family ? { ...model, releaseDate: family } : model
  })

  return {
    models: dedupeBy(withReleaseDates, m => m.slug),
    pricing: dedupeBy(pricing, p => `${p.provider_id}:${p.model_id}:${p.tier}`),
    plan_models: dedupeBy(planModels, p => `${p.plan_id}:${p.model_id}`)
  }
}
