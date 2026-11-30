import { describe, expect, it } from 'vitest'
import { allowanceFor, buildDatabase, dedupeBy, effectiveRates, isGoGoatModel, resolveCatalogModelId, sameSlug } from './build'
import { matchName } from './opencode'
import type { Model } from '../../app/types'
import type { OpenDesignCatalogModel } from './opendesign'
import type { TokenHarborModel } from './tokenharbor'

function makeModel(overrides: Partial<Model> = {}): Model {
  return {
    id: 'acme/widget',
    slug: 'widget',
    name: 'Widget',
    vendor: 'Acme',
    category: 'opensource',
    contextWindow: 100000,
    reasoning: true,
    vision: false,
    inputCost: 1,
    outputCost: 4,
    cacheReadCost: 0.1,
    cacheWriteCost: null,
    tiers: [{ rates: { input: 1, output: 4, cacheRead: 0.1, cacheWrite: null } }],
    minPlanName: 'Go',
    deal: null,
    caps: {},
    intelligenceIndex: 50,
    codingIndex: 55,
    outputTokensPerSec: 100,
    releaseDate: null,
    launchedAt: '2026-09-01',
    timeOfDay: null,
    ...overrides
  }
}

const baseInput = {
  goatModels: [makeModel()],
  goatEstimates: [{ name: 'Widget', budgetUsd: 70, rates: { inputCost: 1, outputCost: 4, cacheReadCost: 0.1 }, shape: { inputTokens: 800, outputTokens: 200, cacheReadTokens: 50000 }, timeOfDay: null }],
  pricingSections: [{ slug: 'widget', rates: { input: 1, output: 4, cacheRead: 0.1, cacheWrite: null } }],
  goCreditsUsd: 10,
  goatFractions: { fiveHour: 0.2, weekly: 0.5 },
  goEstimates: [],
  goFractions: { fiveHour: 0.3, weekly: 0.6 },
  openCodePricing: [],
  openCodeEstimates: [],
  openCodeEndpoints: [],
  openDesignAllowances: [],
  openDesignModels: [],
  openDesignMultipliers: [],
  openDesignUsage: [],
  tokenHarborModels: [],
  tokenHarborBoosts: [],
  openkodoLimits: [],
  openkodoCatalog: [],
  fetchedAt: '2026-09-19T00:00:00.000Z',
  sourceUrls: { goat: 'g', go: 'o', pricingLimits: 'p', openCodeGo: 'oc', openDesignPricing: 'odp', openDesignModels: 'odm', openDesignCredits: 'odc', tokenHarborModels: 'thm', tokenHarborPricing: 'thp', openkodoPlans: 'okp' }
}

describe('matchName', () => {
  it('strips parentheticals like (latest)', () => {
    expect(matchName('DeepSeek V4 Flash (latest)')).toBe(matchName('deepseek v4 flash'))
  })
})

describe('sameSlug', () => {
  it('unifies dots, dashes and case', () => {
    expect(sameSlug('deepseek-v4-1-flash', 'deepseek-v4.1-flash')).toBe(true)
    expect(sameSlug('qwen3-8-max', 'qwen3.8-max')).toBe(true)
    expect(sameSlug('minimax-m2-7', 'minimax-m2.7')).toBe(true)
    expect(sameSlug('kimi-k3', 'kimi-k2.6')).toBe(false)
  })
})

describe('resolveCatalogModelId', () => {
  const cmd = [makeModel({ id: 'deepseek/deepseek-v4.1-flash', slug: 'deepseek-v4-1-flash', name: 'DeepSeek V4.1 Flash' })]

  it('reuses the CMD id despite missing vendor prefix and dot/dash drift', () => {
    expect(resolveCatalogModelId(cmd, 'deepseek-v4.1-flash', 'DeepSeek V4.1 Flash')).toBe('deepseek/deepseek-v4.1-flash')
  })

  it('falls back to display-name matching', () => {
    expect(resolveCatalogModelId(cmd, 'something-else', 'DeepSeek V4.1 Flash')).toBe('deepseek/deepseek-v4.1-flash')
  })

  it('returns null for genuinely new models', () => {
    expect(resolveCatalogModelId(cmd, 'grok-4.6', 'Grok 4.6')).toBeNull()
  })

  it('joins a bare endpoint id to the CMD variant row', () => {
    const hy = [makeModel({ id: 'tencent/hy3-paid', slug: 'tencent-hy3', name: 'Tencent Hy3' })]
    expect(resolveCatalogModelId(hy, 'hy3', 'Hy3')).toBe('tencent/hy3-paid')
  })

  it('leaves an ambiguous bare id unresolved instead of picking a variant', () => {
    const variants = [
      makeModel({ id: 'acme/widget-paid', slug: 'widget-paid', name: 'Widget Paid' }),
      makeModel({ id: 'acme/widget-free', slug: 'widget-free', name: 'Widget Free' })
    ]
    expect(resolveCatalogModelId(variants, 'widget', 'Widget')).toBeNull()
  })
})
describe('dedupeBy', () => {
  it('keeps the first occurrence per key', () => {
    expect(dedupeBy([{ k: 'a', v: 1 }, { k: 'a', v: 2 }, { k: 'b', v: 3 }], r => r.k)).toEqual([
      { k: 'a', v: 1 },
      { k: 'b', v: 3 }
    ])
  })
})

describe('effectiveRates', () => {
  it('prefers off-peak overrides', () => {
    const model = makeModel({ timeOfDay: { offPeak: { input: 0.5 }, effective: 'x' } })
    expect(effectiveRates(model).input).toBe(0.5)
    expect(effectiveRates(model).output).toBe(4)
  })
})

describe('isGoGoatModel', () => {
  it('keeps Go/GOAT and drops Pro/Max premium rows', () => {
    expect(isGoGoatModel(makeModel({ minPlanName: 'Go' }))).toBe(true)
    expect(isGoGoatModel(makeModel({ minPlanName: 'GOAT' }))).toBe(true)
    expect(isGoGoatModel(makeModel({ minPlanName: 'Pro' }))).toBe(false)
    expect(isGoGoatModel(makeModel({ minPlanName: 'Max' }))).toBe(false)
  })
})

describe('buildDatabase scope', () => {
  it('excludes premium models and their rows entirely', () => {
    const db = buildDatabase({ ...baseInput, goatModels: [makeModel({ id: 'a', minPlanName: 'Go' }), makeModel({ id: 'p', name: 'Premium', minPlanName: 'Pro' })] })
    expect(db.models.map(m => m.id)).toEqual(['a'])
    expect(db.plan_models.some(p => p.model_id === 'p')).toBe(false)
    expect(db.pricing.some(p => p.model_id === 'p')).toBe(false)
  })
})

describe('buildDatabase', () => {
  it('emits list-price-first pricing and goat/go rows', () => {
    const db = buildDatabase(baseInput)
    const cmd = db.pricing.filter(p => p.provider_id === 'command-code')
    expect(cmd[0]?.tier).toBe('standard')
    expect(cmd.map(p => p.tier)).toContain('standard')
    const plans = db.plan_models.map(p => p.plan_id).sort()
    expect(plans).toEqual(['cmd-go', 'cmd-goat'])
    expect(db.plan_models[0]?.sourceUrl).toBe('g')
    expect(db.plan_models[0]?.fetchedAt).toBe(baseInput.fetchedAt)
  })

  it('skips the cmd-go row when minPlanName requires GOAT', () => {
    const db = buildDatabase({ ...baseInput, goatModels: [makeModel({ minPlanName: 'GOAT' })] })
    expect(db.plan_models.map(p => p.plan_id)).toEqual(['cmd-goat'])
  })

  it('uses the Go estimates table for cmd-go budgets (per-model credits)', () => {
    const db = buildDatabase({
      ...baseInput,
      goEstimates: [{ name: 'Widget', budgetUsd: 6, rates: { inputCost: 1, outputCost: 4, cacheReadCost: 0.1 }, shape: { inputTokens: 800, outputTokens: 200, cacheReadTokens: 50000 }, timeOfDay: null }]
    })
    const go = db.plan_models.find(p => p.plan_id === 'cmd-go')
    expect(go?.monthly_credits_usd).toBe(6)
    // Go fractions 0.3/0.6: 6 credits at cost 0.0066/req = 909/mo → 273/545/909
    expect(go?.estimates).toEqual({ per_5h: 273, per_week: 545, per_month: 909 })
  })

  it('falls back to flat-budget math when the model is missing from the Go table', () => {
    const db = buildDatabase(baseInput)
    const go = db.plan_models.find(p => p.plan_id === 'cmd-go')
    expect(go?.monthly_credits_usd).toBe(10)
    // Flat $10 at cost 0.0066/req: exact 1515.15/mo → round3 (3 sig digits) 1520;
    // windows on exact month with Go limits 3/6/10 → 455/909/1520
    expect(go?.estimates).toEqual({ per_5h: 455, per_week: 909, per_month: 1520 })
  })

  it('merges OC rows into the CMD model instead of duplicating it', () => {
    const db = buildDatabase({
      ...baseInput,
      openCodePricing: [{ name: 'Widget', tier: 'standard', input: 0.2, output: 0.4, cacheRead: 0.01, cacheWrite: null, monthlyLimit: 15 }],
      openCodeEstimates: [{ name: 'Widget', per5h: 100, perWeek: 200, perMonth: 400 }],
      openCodeEndpoints: [{ name: 'Widget', modelId: 'widget' }]
    })
    expect(db.models.filter(m => m.name === 'Widget')).toHaveLength(1)
    const oc = db.plan_models.filter(p => p.plan_id === 'oc-go')
    expect(oc).toHaveLength(1)
    expect(oc[0]?.model_id).toBe('acme/widget')
  })

  it('keeps catalog metadata when an OC row funds a Pro-only model', () => {
    // Gemini 4 Argon is a Pro model on CMD but Go on OpenCode Go; the OC row
    // still needs the catalog's vendor/context/AA instead of a bare shell.
    const db = buildDatabase({
      ...baseInput,
      goatModels: [makeModel({
        id: 'google/gemini-4-argon',
        slug: 'gemini-4-argon',
        name: 'Gemini 4 Argon',
        vendor: 'Google',
        minPlanName: 'Pro',
        contextWindow: 1000000,
        intelligenceIndex: 52.6
      })],
      openCodePricing: [{ name: 'Gemini 4 Argon', tier: 'standard', input: 2, output: 10, cacheRead: 0.1, cacheWrite: null, monthlyLimit: 30 }],
      openCodeEstimates: [{ name: 'Gemini 4 Argon', per5h: 530, perWeek: 1060, perMonth: 2120 }],
      openCodeEndpoints: [{ name: 'Gemini 4 Argon', modelId: 'gemini-4-argon' }]
    })
    const oc = db.plan_models.filter(p => p.plan_id === 'oc-go')
    expect(oc).toHaveLength(1)
    expect(oc[0]?.model_id).toBe('google/gemini-4-argon')
    expect(db.models.find(m => m.id === 'google/gemini-4-argon')?.vendor).toBe('Google')
    expect(db.models.find(m => m.id === 'google/gemini-4-argon')?.intelligenceIndex).toBe(52.6)
    // Pro models still get no CMD plan row or CMD pricing entry.
    expect(db.plan_models.some(p => p.plan_id === 'cmd-go' && p.model_id === 'google/gemini-4-argon')).toBe(false)
    expect(db.pricing.some(p => p.provider_id === 'command-code' && p.model_id === 'google/gemini-4-argon')).toBe(false)
  })

  it('joins an OpenCode bare id to the CMD variant row instead of duplicating it', () => {
    const db = buildDatabase({
      ...baseInput,
      goatModels: [makeModel({ id: 'tencent/hy3-paid', slug: 'tencent-hy3', name: 'Tencent Hy3' })],
      openCodePricing: [{ name: 'Hy3', tier: 'standard', input: 0.14, output: 0.58, cacheRead: 0.035, cacheWrite: null, monthlyLimit: 60 }],
      openCodeEstimates: [{ name: 'Hy3', per5h: 4300, perWeek: 10750, perMonth: 21500 }],
      openCodeEndpoints: [{ name: 'Hy3', modelId: 'hy3' }]
    })
    expect(db.models.map(m => m.id)).toEqual(['tencent/hy3-paid'])
    const oc = db.plan_models.filter(p => p.plan_id === 'oc-go')
    expect(oc).toHaveLength(1)
    expect(oc[0]?.model_id).toBe('tencent/hy3-paid')
    expect(db.pricing.filter(p => p.provider_id === 'opencode').map(p => p.model_id)).toEqual(['tencent/hy3-paid'])
  })

  it('maps OC tables with generated ids for rows lacking endpoints', () => {
    const db = buildDatabase({
      ...baseInput,
      openCodePricing: [{ name: 'Solo', tier: 'standard', input: 0.2, output: 0.4, cacheRead: 0.01, cacheWrite: null, monthlyLimit: 15 }],
      openCodeEstimates: [{ name: 'Solo', per5h: 100, perWeek: 200, perMonth: 400 }],
      openCodeEndpoints: []
    })
    const oc = db.plan_models.filter(p => p.plan_id === 'oc-go')
    expect(oc).toHaveLength(1)
    expect(oc[0]?.monthly_credits_usd).toBe(15)
    expect(oc[0]?.estimates?.per_month).toBe(400)
    expect(db.models.some(m => m.id === 'opencode/solo')).toBe(true)
  })

  it('keeps openCodeCatalogModels metadata when an OC model is absent from CMD catalog', () => {
    const db = buildDatabase({
      ...baseInput,
      openCodePricing: [{ name: 'Qwen4 Max', tier: 'standard', input: 1.5, output: 4.5, cacheRead: 0.075, cacheWrite: null, monthlyLimit: 15 }],
      openCodeEstimates: [{ name: 'Qwen4 Max', per5h: 463, perWeek: 1157.5, perMonth: 2315 }],
      openCodeEndpoints: [{ name: 'Qwen4 Max', modelId: 'qwen4-max' }],
      openCodeCatalogModels: [makeModel({
        id: 'qwen4-max',
        slug: 'qwen4-max',
        name: 'Qwen4 Max',
        vendor: 'Alibaba',
        contextWindow: 1000000,
        releaseDate: '2026-11-16',
        vision: true,
        reasoning: true
      })]
    })
    const oc = db.plan_models.filter(p => p.plan_id === 'oc-go')
    expect(oc).toHaveLength(1)
    expect(oc[0]?.model_id).toBe('qwen4-max')
    const qwen = db.models.find(m => m.id === 'qwen4-max')
    expect(qwen).toBeDefined()
    expect(qwen?.vendor).toBe('Alibaba')
    expect(qwen?.contextWindow).toBe(1000000)
    expect(qwen?.releaseDate).toBe('2026-11-16')
    expect(qwen?.vision).toBe(true)
    expect(qwen?.reasoning).toBe(true)
  })

  it('drops free OC promo rows entirely, like goat free models', () => {
    // Live OC page: "Space Bunny Free | Free | Free | Free | - | Unlimited"
    // parses to null rates + null estimates, then borrows the $60 plan
    // credit and enters chart 1 as a phantom paid model.
    const db = buildDatabase({
      ...baseInput,
      openCodePricing: [{ name: 'Space Bunny Free', tier: 'standard', input: null, output: null, cacheRead: null, cacheWrite: null, monthlyLimit: null }],
      openCodeEstimates: [{ name: 'Space Bunny Free', per5h: null, perWeek: null, perMonth: null }],
      openCodeEndpoints: [{ name: 'Space Bunny Free', modelId: 'space-bunny-free' }]
    })
    expect(db.models.some(m => m.id === 'space-bunny-free')).toBe(false)
    expect(db.plan_models.some(p => p.model_id === 'space-bunny-free')).toBe(false)
    expect(db.pricing.some(p => p.model_id === 'space-bunny-free')).toBe(false)
  })

  it('keeps OC rows with null rates but a published monthly limit', () => {
    // A paid row whose rate cells failed to parse must not be dropped
    // silently: the published limit proves it is a real offering.
    const db = buildDatabase({
      ...baseInput,
      openCodePricing: [{ name: 'Glitch', tier: 'standard', input: null, output: null, cacheRead: null, cacheWrite: null, monthlyLimit: 60 }],
      openCodeEstimates: [],
      openCodeEndpoints: []
    })
    expect(db.models.some(m => m.id === 'opencode/glitch')).toBe(true)
    expect(db.plan_models.some(p => p.model_id === 'opencode/glitch')).toBe(true)
  })
})

const odAllowancesFixture = [{ name: 'Go', monthly: 10, codingCredits: 220, weeklyWindow: 55, fiveHourWindow: 18 }]

function odModel(overrides: Partial<OpenDesignCatalogModel> = {}): OpenDesignCatalogModel {
  return {
    id: 'widget',
    slug: 'widget',
    name: 'Widget',
    vendor: 'Acme',
    plans: ['go', 'plus', 'pro', 'max'],
    tiers: [{ input: 0.3, output: 1.2, cacheRead: 0.006, cacheWrite: null }],
    ...overrides
  }
}

describe('allowanceFor', () => {
  it('reads the Coding Plan credits and windows of the named plan', () => {
    expect(allowanceFor(odAllowancesFixture, 'go')?.codingCredits).toBe(220)
    expect(allowanceFor(odAllowancesFixture, 'go')?.weeklyWindow).toBe(55)
    expect(allowanceFor(odAllowancesFixture, 'Missing')).toBeNull()
  })
})

describe('buildDatabase - OpenDesign Go pool plan', () => {
  it('gives every Go-eligible model the whole shared pool as its credit', () => {
    const db = buildDatabase({
      ...baseInput,
      openDesignAllowances: odAllowancesFixture,
      openDesignModels: [odModel()],
      openDesignMultipliers: [{ name: 'Widget', multiplier: 1 }]
    })
    const row = db.plan_models.find(p => p.plan_id === 'od-go')
    expect(row?.model_id).toBe('acme/widget')
    expect(row?.monthly_credits_usd).toBe(60)
    // 800 in + 200 out + 50K cache at $0.3/$1.2/$0.006 = $0.00078/req
    // → 76,923 req/mo → round3 76900; the $60 pool is what one model can draw
    // (the vendor's $220 is its largest allocation), so the windows rescale to
    // $4.91 per 5h and $15 per 7d → 6290 / 19200.
    expect(row?.estimates).toEqual({ per_5h: 6290, per_week: 19200, per_month: 76900 })
    // Credit from the plan table, multiplier from the credits page, rates from
    // the catalog: all three recorded.
    expect(row?.sourceUrl).toBe('odp')
    expect(row?.note).toBe('Pool 60/mo at 1× from odc; rates from odm')
  })

  it('falls back to the static pool when the page stops listing the Go row', () => {
    const db = buildDatabase({
      ...baseInput,
      openDesignModels: [odModel()],
      openDesignMultipliers: [{ name: 'Widget', multiplier: 1 }]
    })
    expect(db.plan_models.find(p => p.plan_id === 'od-go')?.monthly_credits_usd).toBe(60)
  })

  it('prices a plan-only model without granting it Go credit', () => {
    const db = buildDatabase({
      ...baseInput,
      openDesignAllowances: odAllowancesFixture,
      openDesignModels: [odModel({ plans: ['pro', 'max'] })]
    })
    expect(db.pricing.filter(p => p.provider_id === 'open-design').map(p => p.model_id)).toEqual(['acme/widget'])
    expect(db.plan_models.some(p => p.plan_id === 'od-go')).toBe(false)
  })

  it('maps input-length tiers to standard then extended', () => {
    const db = buildDatabase({
      ...baseInput,
      openDesignAllowances: odAllowancesFixture,
      openDesignModels: [odModel({
        tiers: [
          { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5 },
          { input: 4, output: 15, cacheRead: 0.2, cacheWrite: 5 }
        ]
      })]
    })
    expect(db.pricing.filter(p => p.provider_id === 'open-design').map(p => p.tier)).toEqual(['standard', 'extended'])
  })

  it('converts the pool by the model credit multiplier', () => {
    // Credits spent = usage × multiplier, so a 0.5× model draws $120 of usage
    // from the $60 pool, a 2× model $30 and a 4× model $15 — which is exactly
    // the vendor's own usage column (open-design.ai/model-credits). Only one
    // catalog model is available here, so each multiplier gets its own build.
    const build = (multiplier: number) => {
      const db = buildDatabase({
        ...baseInput,
        openDesignAllowances: odAllowancesFixture,
        openDesignModels: [odModel()],
        openDesignMultipliers: [{ name: 'Widget', multiplier }]
      })
      const row = db.plan_models.find(p => p.plan_id === 'od-go')
      return { credits: row?.monthly_credits_usd, perMonth: row?.estimates?.per_month, note: row?.note }
    }
    // $120 of usage at $0.00078/req = 153,846 → round3 154000.
    expect(build(0.5)).toMatchObject({ credits: 120, perMonth: 154000 })
    expect(build(2)).toMatchObject({ credits: 30, perMonth: 38500 })
    expect(build(4)).toMatchObject({ credits: 15, perMonth: 19200 })
    expect(build(1)).toMatchObject({ credits: 60, perMonth: 76900 })
    expect(build(0.5).note).toBe('Pool 60/mo at 0.5× from odc; rates from odm')
  })

  it('skips a legacy panel that has no catalog card at all', () => {
    // 13 live panels are legacy rate cards (older Grok/GLM/Opus versions) with
    // no `a.catalog-card`: they are not offered by any plan, so neither their
    // rates nor a row may enter the dataset.
    const db = buildDatabase({
      ...baseInput,
      openDesignAllowances: odAllowancesFixture,
      openDesignModels: [odModel({ plans: [] })]
    })
    expect(db.pricing.some(p => p.provider_id === 'open-design')).toBe(false)
    expect(db.plan_models.some(p => p.plan_id === 'od-go')).toBe(false)
  })

  it('funds every Design Plan model, including ones with no /models panel', () => {
    // Go's model list includes MiniMax M3.1 Flash and DeepSeek V4.1 Flash Eco,
    // neither of which has a panel with rates: membership comes from the credit
    // multiplier table, and their rows carry credit with null estimates.
    const db = buildDatabase({
      ...baseInput,
      openDesignAllowances: odAllowancesFixture,
      openDesignModels: [odModel()],
      openDesignMultipliers: [
        { name: 'Widget', multiplier: 1 },
        { name: 'MiniMax M3.1 Flash', multiplier: 1 },
        { name: 'DeepSeek V4.1 Flash Eco', multiplier: 0.27 }
      ]
    })
    const rows = db.plan_models.filter(p => p.plan_id === 'od-go')
    expect(rows).toHaveLength(3)
    const byModel = new Map(db.models.map(m => [m.id, m.name]))
    const summary = rows.map(r => [byModel.get(r.model_id), r.monthly_credits_usd, r.estimates])
    expect(summary).toEqual([
      ['Widget', 60, { per_5h: 6290, per_week: 19200, per_month: 76900 }],
      // In the catalog, but OpenDesign publishes no rates for it.
      ['MiniMax M3.1 Flash', 60, null],
      // Not in any catalog source: gets a minimal entry so the row can exist.
      // $60 ÷ 0.27 — the usage the pool would buy, not the $220 the vendor
      // prints for Eco (its own quoted row, covered by the test below).
      ['DeepSeek V4.1 Flash Eco', 222.22, null]
    ])
    expect(rows[2]?.note).toBe('Pool 60/mo at 0.27× from odc; no published rates')
  })

  it('shows the vendor monthly usage value, not pool ÷ multiplier', () => {
    // The vendor's table prints $220 for Eco (its usage at the $60 baseline);
    // `pool ÷ multiplier` would print $814.81, a number they never publish.
    const db = buildDatabase({
      ...baseInput,
      openDesignAllowances: odAllowancesFixture,
      openDesignModels: [odModel()],
      openDesignMultipliers: [
        { name: 'Widget', multiplier: 1 },
        { name: 'DeepSeek V4.1 Flash Eco', multiplier: 0.27 }
      ],
      openDesignUsage: [
        { name: 'Widget', requestsPerWeek: 18000, monthlyUsageUsd: 60 },
        { name: 'DeepSeek V4.1 Flash Eco', requestsPerWeek: 266933, monthlyUsageUsd: 220 }
      ]
    })
    const rows = db.plan_models.filter(p => p.plan_id === 'od-go')
    expect(rows.map(r => r.monthly_credits_usd).sort((a, b) => a - b)).toEqual([60, 220])
    // The quoted row says where both numbers came from.
    expect(rows[1]?.note).toContain('monthly usage $220 and requests from the vendor')
  })

  it('prefers the vendor request estimate when the usage table quotes one', () => {
    // Same shape as Command Code / OpenCode Go: the published request count wins
    // over the repo's derivation, and it reaches a model with no published rates
    // (Eco), which otherwise carries null estimates.
    const db = buildDatabase({
      ...baseInput,
      openDesignAllowances: odAllowancesFixture,
      openDesignModels: [odModel()],
      openDesignMultipliers: [
        { name: 'Widget', multiplier: 1 },
        { name: 'DeepSeek V4.1 Flash Eco', multiplier: 0.27 }
      ],
      openDesignUsage: [
        { name: 'Widget', requestsPerWeek: 266933, monthlyUsageUsd: null },
        { name: 'DeepSeek V4.1 Flash Eco', requestsPerWeek: 3000, monthlyUsageUsd: null }
      ]
    })
    const rows = db.plan_models.filter(p => p.plan_id === 'od-go')
    const byCredit = new Map(rows.map(r => [r.monthly_credits_usd, r]))
    // Plans split the month into four 7-day windows; 5-hour keeps its share
    // ($4.91 of the $60 pool).
    expect(byCredit.get(60)?.estimates).toEqual({ per_5h: 87400, per_week: 267000, per_month: 1070000 })
    expect(byCredit.get(222.22)?.estimates).toEqual({ per_5h: 982, per_week: 3000, per_month: 12000 })
    expect(byCredit.get(222.22)?.note)
      .toBe('Pool 60/mo at 0.27× from odc; requests from the vendor\'s Coding Plan usage table (Go column) on odp')
    // The credit is still the pool share, never the normalised usage column.
    expect(byCredit.get(222.22)?.monthly_credits_usd).toBe(222.22)
  })

  it('leaves models outside the catalog out of the dataset', () => {
    const db = buildDatabase({
      ...baseInput,
      openDesignAllowances: odAllowancesFixture,
      openDesignModels: [odModel({ id: 'ghost-1', slug: 'ghost-1', name: 'Ghost' })]
    })
    expect(db.models.map(m => m.id)).toEqual(['acme/widget'])
    expect(db.pricing.some(p => p.provider_id === 'open-design')).toBe(false)
    expect(db.plan_models.some(p => p.plan_id === 'od-go')).toBe(false)
  })
})

function thModel(overrides: Partial<TokenHarborModel> = {}): TokenHarborModel {
  return {
    id: 'widget',
    label: 'Widget',
    family: 'acme',
    tier: 'value',
    priceIn: 0.1,
    priceOut: 0.5,
    cacheRead: 0.01,
    cacheWrite: null,
    contextWindow: 100000,
    maxOutput: null,
    intelligenceIndex: null,
    inputModalities: ['text'],
    isFree: false,
    speedOf: null,
    ...overrides
  }
}

describe('buildDatabase - TokenHarbor Agent Pass', () => {
  const agentModels = [
    thModel({ id: 'glm-5.3-flash', label: 'GLM 5.3 Flash', family: 'z-ai', priceIn: 0.15, priceOut: 0.5, cacheRead: 0.03, contextWindow: 1000000, intelligenceIndex: 27.8 }),
    // By-name: above the output cap and still funded.
    thModel({ id: 'gpt-5.6-luna', label: 'GPT-5.6 Luna', family: 'openai', priceIn: 0.2, priceOut: 1.2, cacheRead: 0.02 }),
    thModel({ id: 'claude-opus-5.5', label: 'Claude Opus 5.5', family: 'anthropic', priceIn: 4, priceOut: 20 }),
    thModel({ id: 'mimo-v2.5:free', label: 'MiMo V2.5', priceIn: 0, priceOut: 0, isFree: true })
  ]

  it('funds only the rule-eligible paid models and prices the published profile', () => {
    const db = buildDatabase({
      ...baseInput,
      tokenHarborModels: agentModels,
      tokenHarborBoosts: [{ name: 'GLM 5.3 Flash', multiple: 2, promo: false }]
    })
    const rows = db.plan_models.filter(p => p.plan_id === 'th-agent')
    // Opus is outside the price caps and the free route is never funded.
    expect(rows.map(r => r.model_id).sort()).toEqual(['tokenharbor/glm-5-3-flash', 'tokenharbor/gpt-5-6-luna'])

    const glm = rows.find(r => r.model_id === 'tokenharbor/glm-5-3-flash')
    // Model Boost 2× stretches the $10 pool to $20 of usage; 10K in (8K cache)
    // + 1K out at $0.15/$0.5/$0.03 = $0.00104/req → 19231/4810 per month/week.
    expect(glm?.monthly_credits_usd).toBe(20)
    expect(glm?.estimates).toEqual({ per_5h: null, per_week: 4810, per_month: 19200 })
    expect(glm?.sourceUrl).toBe('thp')
    expect(glm?.note).toContain('Model Boost 2×')

    const luna = rows.find(r => r.model_id === 'tokenharbor/gpt-5-6-luna')
    expect(luna?.monthly_credits_usd).toBe(10)
    // $0.00176/req → 5681.8/mo → round3; the pass publishes no 5-hour window.
    expect(luna?.estimates).toEqual({ per_5h: null, per_week: 1420, per_month: 5680 })

    // Gateway-only models still carry real metadata: vendor from the published
    // family and the vendor's own intelligence index.
    const entry = db.models.find(m => m.id === 'tokenharbor/glm-5-3-flash')
    expect(entry).toMatchObject({ vendor: 'Z.ai', contextWindow: 1000000, intelligenceIndex: 27.8 })
    expect(db.pricing.filter(p => p.provider_id === 'tokenharbor').map(p => [p.model_id, p.input, p.output]))
      .toEqual([
        ['tokenharbor/glm-5-3-flash', 0.15, 0.5],
        ['tokenharbor/gpt-5-6-luna', 0.2, 1.2]
      ])
  })

  it('does not stretch the pool for a promo badge', () => {
    // "2x usage during the promo" is promo-shaped: the promo already sits in
    // the published rate, so the pool must not be doubled on top of it.
    const db = buildDatabase({
      ...baseInput,
      tokenHarborModels: [agentModels[0]!],
      tokenHarborBoosts: [{ name: 'GLM 5.3 Flash', multiple: 2, promo: true }]
    })
    const row = db.plan_models.find(p => p.plan_id === 'th-agent')
    expect(row?.monthly_credits_usd).toBe(10)
    expect(row?.note).toContain('promo multiplier not applied')
  })

  it('merges a TokenHarbor model into the CMD catalog row instead of duplicating it', () => {
    const db = buildDatabase({
      ...baseInput,
      tokenHarborModels: [thModel({ id: 'widget', label: 'Widget', priceIn: 0.1, priceOut: 0.5, cacheRead: 0.01 })]
    })
    expect(db.models.filter(m => m.slug === 'widget')).toHaveLength(1)
    expect(db.plan_models.find(p => p.plan_id === 'th-agent')?.model_id).toBe('acme/widget')
  })

  it('joins a dated TokenHarbor pin to the catalog row that other plans use', () => {
    // TokenHarbor sells "deepseek-v4.1-flash-1017" while Command Code lists the
    // same model as deepseek/deepseek-v4.1-flash ("(latest)"): without the alias
    // the pass quota would sit on a second, metadata-poor row.
    const db = buildDatabase({
      ...baseInput,
      goatModels: [makeModel({
        id: 'deepseek/deepseek-v4.1-flash',
        slug: 'deepseek-v4-1-flash',
        name: 'DeepSeek V4.1 Flash (latest)',
        vendor: 'DeepSeek',
        inputCost: 0.3,
        outputCost: 1.2,
        cacheReadCost: 0.003,
        contextWindow: 1048576,
        intelligenceIndex: 39.5
      })],
      tokenHarborModels: [thModel({
        id: 'deepseek-v4.1-flash-1017',
        label: 'DeepSeek V4.1 Flash 1017',
        family: 'deepseek',
        priceIn: 0.15,
        priceOut: 0.6,
        cacheRead: 0.003,
        contextWindow: 1048576
      })]
    })
    const row = db.plan_models.find(p => p.plan_id === 'th-agent')
    expect(row?.model_id).toBe('deepseek/deepseek-v4.1-flash')
    // $10 pool at $0.000924/req (the published promo rate) → 10823 → round3.
    expect(row?.monthly_credits_usd).toBe(10)
    expect(row?.estimates).toEqual({ per_5h: null, per_week: 2710, per_month: 10800 })
    expect(db.models.filter(m => m.slug === 'deepseek-v4-1-flash')).toHaveLength(1)
    expect(db.pricing.filter(p => p.provider_id === 'tokenharbor').map(p => p.model_id))
      .toEqual(['deepseek/deepseek-v4.1-flash'])
  })
})

describe('buildDatabase - TokenHarbor dated pins', () => {
  it('joins the fast serving tier pin to the CMD catalog row too', () => {
    // Token Harbor sells the fast tier as `deepseek-v4.1-flash-1017-fast`;
    // Command Code lists the same model as deepseek/deepseek-v4.1-flash-fast.
    const db = buildDatabase({
      ...baseInput,
      goatModels: [makeModel({
        id: 'deepseek/deepseek-v4.1-flash-fast',
        slug: 'deepseek-v4-1-flash-fast',
        name: 'DeepSeek V4.1 Flash Fast (latest)',
        vendor: 'DeepSeek',
        inputCost: 0.6,
        outputCost: 2.4,
        cacheReadCost: 0.014,
        contextWindow: 1048576
      })],
      tokenHarborModels: [thModel({
        id: 'deepseek-v4.1-flash-1017-fast',
        label: 'DeepSeek V4.1 Flash 1017 Fast',
        family: 'deepseek',
        priceIn: 0.6,
        priceOut: 2.4,
        cacheRead: 0.014,
        contextWindow: 1048576
      })]
    })
    // The CMD plan rows were already on the joined id; the Office Pass lands
    // there too (the fast tier's rates sit above the Agent caps, so no
    // th-agent row). No second, metadata-poor model for the pin.
    const plans = db.plan_models.filter(p => p.model_id === 'deepseek/deepseek-v4.1-flash-fast').map(p => p.plan_id).sort()
    expect(plans).toEqual(['cmd-go', 'cmd-goat', 'th-office'])
    expect(db.models.filter(m => m.slug === 'deepseek-v4-1-flash-fast')).toHaveLength(1)
    expect(db.pricing.filter(p => p.provider_id === 'tokenharbor').map(p => p.model_id))
      .toEqual(['deepseek/deepseek-v4.1-flash-fast'])
  })
})

describe('buildDatabase - release dates', () => {
  it('applies an override where the live sources are wrong', () => {
    const db = buildDatabase({
      ...baseInput,
      // models.dev dates this off GLM-5.2 (2026-06-13); the lab announced the
      // variant on 2026-06-23, which is what the override holds.
      goatModels: [makeModel({ id: 'zai-org/GLM-5.2-Fast', slug: 'GLM-5.2-Fast', name: 'GLM-5.2 Fast', vendor: 'Z.ai' })]
    })
    expect(db.models.find(m => m.id === 'zai-org/GLM-5.2-Fast')?.releaseDate).toBe('2026-06-23')
  })

  it('leaves a model to models.dev when no override covers it', () => {
    const db = buildDatabase({
      ...baseInput,
      goatModels: [makeModel({ id: 'tencent/hy4-preview', slug: 'hy4-preview', name: 'Tencent Hy4 Preview', vendor: 'Tencent' })]
    })
    // No hardcoded date of its own — filled by the live models.dev source.
    expect(db.models.find(m => m.id === 'tencent/hy4-preview')?.releaseDate).toBeNull()
  })

  it('falls back to models.dev for a model neither the payload nor an override dates', () => {
    const db = buildDatabase({
      ...baseInput,
      goatModels: [makeModel({ id: 'meta/muse-ember', slug: 'muse-ember', name: 'Muse Ember', vendor: 'Meta' })],
      modelsDevJson: JSON.stringify({
        vercel: { models: { 'meta/muse-ember': { name: 'Muse Ember', release_date: '2026-11-09' } } },
        kilo: { models: { 'meta/muse-ember': { name: 'Meta: Muse Ember', release_date: '2026-11-09' } } }
      })
    })
    expect(db.models.find(m => m.id === 'meta/muse-ember')?.releaseDate).toBe('2026-11-09')
  })

  it('gives a variant its base model date instead of a copied entry', () => {
    const db = buildDatabase({
      ...baseInput,
      goatModels: [
        makeModel({ id: 'deepseek/deepseek-v4.1-flash', slug: 'deepseek-v4.1-flash', name: 'DeepSeek V4.1 Flash', releaseDate: '2026-09-10' }),
        makeModel({ id: 'deepseek/deepseek-v4.1-flash-ultrafast', slug: 'deepseek-v4.1-flash-ultrafast', name: 'DeepSeek V4.1 Flash Ultrafast' }),
        // A snapshot id carries its own release, so it must not inherit.
        makeModel({ id: 'inclusionai/ling-3.1-flash-1019', slug: 'ling-3.1-flash-1019', name: 'Ling 3.1 Flash 1019' })
      ]
    })
    expect(db.models.find(m => m.slug === 'deepseek-v4.1-flash-ultrafast')?.releaseDate).toBe('2026-09-10')
    expect(db.models.find(m => m.slug === 'ling-3.1-flash-1019')?.releaseDate).toBeNull()
  })

  it('keeps a date the payload publishes — the fallbacks never override', () => {
    const db = buildDatabase({
      ...baseInput,
      goatModels: [makeModel({ id: 'zai-org/GLM-5.2-Fast', slug: 'GLM-5.2-Fast', name: 'GLM-5.2 Fast', vendor: 'Z.ai', releaseDate: '2026-08-27' })]
    })
    expect(db.models.find(m => m.id === 'zai-org/GLM-5.2-Fast')?.releaseDate).toBe('2026-08-27')
  })
})

describe('buildDatabase - TokenHarbor Office Pass', () => {
  const officeModels = [
    thModel({ id: 'glm-5.3-flash', label: 'GLM 5.3 Flash', family: 'z-ai', priceIn: 0.15, priceOut: 0.5, cacheRead: 0.03, contextWindow: 1000000, intelligenceIndex: 27.8 }),
    // Office price rule: inside $1 in / $4 out, above the Agent caps.
    thModel({ id: 'deepseek-v4.1-flash', label: 'DeepSeek V4.1 Flash', family: 'deepseek', priceIn: 0.3, priceOut: 1.2, cacheRead: 0.03 }),
    // Office by-name: far above the caps.
    thModel({ id: 'claude-sonnet-5', label: 'Claude Sonnet 5', family: 'anthropic', priceIn: 2, priceOut: 10, cacheRead: 0.2 }),
    // Office-priced but neither by-name nor inside the caps → not funded.
    thModel({ id: 'claude-opus-5.5', label: 'Claude Opus 5.5', family: 'anthropic', priceIn: 4, priceOut: 20 }),
    thModel({ id: 'mimo-v2.5:free', label: 'MiMo V2.5', priceIn: 0, priceOut: 0, isFree: true })
  ]

  it('funds the agent rule, the office caps and the office by-name list at the $35 pool', () => {
    const db = buildDatabase({ ...baseInput, tokenHarborModels: officeModels })
    const rows = db.plan_models.filter(p => p.plan_id === 'th-office')
    expect(rows.map(r => r.model_id).sort()).toEqual([
      'tokenharbor/claude-sonnet-5',
      'tokenharbor/deepseek-v4-1-flash',
      'tokenharbor/glm-5-3-flash'
    ])
    expect(rows.map(r => r.monthly_credits_usd)).toEqual([35, 35, 35])
    // $35 pool at the published profile ($0.00104/req for GLM) → 33654 →
    // round3; weekly is a quarter of the four-week cycle, 5h stays null.
    expect(rows.find(r => r.model_id === 'tokenharbor/glm-5-3-flash')?.estimates)
      .toEqual({ per_5h: null, per_week: 8410, per_month: 33700 })
    expect(rows.find(r => r.model_id === 'tokenharbor/glm-5-3-flash')?.note)
      .toContain('Office Pass rule (≤ $1 in / $4 out per 1M, plus by-name, including everything the Agent Pass funds)')
    // The Agent Pass rows are unchanged by the office pass: the agent rule
    // funds only GLM here (the base DeepSeek sits above the agent caps).
    const agentRows = db.plan_models.filter(p => p.plan_id === 'th-agent')
    expect(agentRows.map(r => r.model_id)).toEqual(['tokenharbor/glm-5-3-flash'])
    expect(agentRows[0]?.monthly_credits_usd).toBe(10)
  })

  it('stretches the office pool with a standing Model Boost, like the agent pool', () => {
    const db = buildDatabase({
      ...baseInput,
      tokenHarborModels: [officeModels[0]!],
      tokenHarborBoosts: [{ name: 'GLM 5.3 Flash', multiple: 2, promo: false }]
    })
    const row = db.plan_models.find(p => p.plan_id === 'th-office')
    expect(row?.monthly_credits_usd).toBe(70)
    expect(row?.estimates).toEqual({ per_5h: null, per_week: 16800, per_month: 67300 })
    expect(row?.note).toContain('Model Boost 2×')
  })
})

describe('openkodo go rows', () => {
  const okCatalog = [
    {
      code: 'glm-5.3-flash',
      name: 'GLM-5.3 Flash',
      vendor: 'Z.ai',
      contextWindow: 1000000,
      input: 0.15,
      output: 0.5,
      cacheRead: 0.03,
      cacheWrite: null,
      offPeakInput: null,
      offPeakOutput: null,
      offPeakCacheRead: null,
      vision: false,
      reasoning: true,
      isActive: true
    },
    {
      code: 'deepseek-v4.1-flash-1017',
      name: 'DeepSeek V4.1 Flash 1017',
      vendor: 'DeepSeek',
      contextWindow: 1000000,
      input: 0.3,
      output: 1.2,
      cacheRead: 0.006,
      cacheWrite: null,
      offPeakInput: 0.15,
      offPeakOutput: 0.6,
      offPeakCacheRead: 0.003,
      vision: true,
      reasoning: true,
      isActive: true
    },
    {
      code: 'gpt-6.2-sol',
      name: 'GPT-6.2 Sol',
      vendor: 'OpenAI',
      contextWindow: 1000000,
      input: 2,
      output: 10,
      cacheRead: 0.2,
      cacheWrite: null,
      offPeakInput: null,
      offPeakOutput: null,
      offPeakCacheRead: null,
      vision: true,
      reasoning: true,
      isActive: true
    }
  ]
  const okLimits = [
    { planCode: 'go', code: 'glm-5.3-flash', monthlyLimitUsd: 66, fiveHourRequests: 7700 },
    { planCode: 'go', code: 'deepseek-v4.1-flash-1017', monthlyLimitUsd: 100, fiveHourRequests: 56400 },
    { planCode: 'go', code: 'gpt-6.2-sol', monthlyLimitUsd: 17, fiveHourRequests: 1200 },
    { planCode: 'pro', code: 'glm-5.3-flash', monthlyLimitUsd: 132, fiveHourRequests: 15400 }
  ]
  // The CMD catalog entry the deepseek snapshot pin joins to.
  const cmdFlash = makeModel({
    id: 'deepseek/deepseek-v4.1-flash',
    slug: 'deepseek-v4-1-flash',
    name: 'DeepSeek V4.1 Flash',
    vendor: 'DeepSeek',
    minPlanName: 'Go'
  })

  it('emits rows with the published monthly cap and the page-derived request table', () => {
    const db = buildDatabase({ ...baseInput, goatModels: [makeModel(), cmdFlash], openkodoLimits: okLimits, openkodoCatalog: okCatalog })
    const rows = db.plan_models.filter(p => p.plan_id === 'ok-go')
    // Only the plan under comparison; the pro rows stay out.
    expect(rows).toHaveLength(3)
    const glm = rows.find(r => r.model_id === 'openkodo/glm-5-3-flash')
    expect(glm?.monthly_credits_usd).toBe(66)
    // Requests = the pricing page's calculator shape. glm-5.3-flash has no
    // off-peak rates, so cost = 10K·$0.15 + 90K·$0.03 + 500·$0.5 = 4,450μ$ and
    // each window = floor(cap ÷ cost): $25/5h → 5,617 · $50 → 11,235 · $100 →
    // 22,471 — the same numbers the vendor's table displays for the shape.
    expect(glm?.estimates).toEqual({ per_5h: 5617, per_week: 11235, per_month: 22471 })
    expect(glm?.note).toContain('Synced 2026-09-19 from okp')
    expect(glm?.note).toContain('monthly limit $66 is the published per-model cap')
  })

  it('joins snapshot pins to the catalog model so pricing and metadata merge', () => {
    const db = buildDatabase({ ...baseInput, goatModels: [makeModel(), cmdFlash], openkodoLimits: okLimits, openkodoCatalog: okCatalog })
    // deepseek-v4.1-flash-1017 is the same model the CMD payload lists as
    // deepseek/deepseek-v4.1-flash — the row joins it, no duplicate model.
    const row = db.plan_models.find(p => p.plan_id === 'ok-go' && p.model_id === 'deepseek/deepseek-v4.1-flash')
    expect(row?.monthly_credits_usd).toBe(100)
    // Requests = the pricing page's calculator shape, off-peak rates preferred:
    // cost = 10K·$0.15 + 90K·$0.003 + 500·$0.6 = 2,070μ$ → $25/5h → 12,077 ·
    // $50 → 24,154 · $100 → 48,309 (the page displays 12,077/5h for this model;
    // its legacy API field still says 56,400 and is deliberately ignored).
    expect(row?.estimates).toEqual({ per_5h: 12077, per_week: 24154, per_month: 48309 })
    expect(db.models.filter(m => m.slug === 'deepseek-v4-1-flash')).toHaveLength(1)
    // Both pricing tiers land on the joined model.
    const tiers = db.pricing.filter(p => p.provider_id === 'openkodo' && p.model_id === 'deepseek/deepseek-v4.1-flash').map(p => p.tier)
    expect(tiers).toEqual(['standard', 'off_peak'])
    const offPeak = db.pricing.find(p => p.provider_id === 'openkodo' && p.model_id === 'deepseek/deepseek-v4.1-flash' && p.tier === 'off_peak')
    expect(offPeak).toMatchObject({ input: 0.15, output: 0.6, cache_read: 0.003 })
  })

  it('adds catalog entries for OpenKodo-only models', () => {
    const db = buildDatabase({ ...baseInput, goatModels: [makeModel(), cmdFlash], openkodoLimits: okLimits, openkodoCatalog: okCatalog })
    const sol = db.models.find(m => m.id === 'openkodo/gpt-6-2-sol')
    expect(sol).toMatchObject({ name: 'GPT-6.2 Sol', vendor: 'OpenAI', contextWindow: 1000000, inputCost: 2, outputCost: 10 })
  })

  it('drops limits codes the catalog dropped or marked inactive', () => {
    const db = buildDatabase({
      ...baseInput,
      goatModels: [makeModel(), cmdFlash],
      openkodoLimits: [
        ...okLimits,
        // A limits code the vendor removed from the catalog (old pinned Claude).
        { planCode: 'go', code: 'claude-fable-5-1', monthlyLimitUsd: 10, fiveHourRequests: 700 }
      ],
      openkodoCatalog: [
        ...okCatalog,
        { ...okCatalog[0]!, code: 'glm-5.2', name: 'GLM-5.2', isActive: false }
      ]
    })
    const rows = db.plan_models.filter(p => p.plan_id === 'ok-go')
    expect(rows).toHaveLength(3)
    // No row for the catalog-dropped pin...
    expect(rows.find(r => r.model_id.includes('claude-fable'))).toBeUndefined()
    // ...nor for the catalog model the vendor marked inactive.
    expect(rows.find(r => r.model_id === 'openkodo/glm-5-2')).toBeUndefined()
    // A dropped code leaves no trace in the catalog or the pricing table either.
    expect(db.models.find(m => m.id.includes('claude-fable'))).toBeUndefined()
    expect(db.models.find(m => m.id === 'openkodo/glm-5-2')).toBeUndefined()
    expect(db.pricing.find(row => row.provider_id === 'openkodo' && row.model_id.includes('glm-5-2'))).toBeUndefined()
  })

  it('publishes no estimates when the model publishes no rates', () => {
    const db = buildDatabase({
      ...baseInput,
      goatModels: [makeModel(), cmdFlash],
      openkodoLimits: [
        { planCode: 'go', code: 'glm-5.3-flash', monthlyLimitUsd: 66, fiveHourRequests: null },
        { planCode: 'go', code: 'unrated-model', monthlyLimitUsd: 17, fiveHourRequests: 900 }
      ],
      openkodoCatalog: [
        ...okCatalog,
        // A limits code whose catalog entry carries no rates at all.
        { ...okCatalog[0]!, code: 'unrated-model', name: 'Unrated', input: null, output: null, cacheRead: null, offPeakInput: null, offPeakOutput: null, offPeakCacheRead: null }
      ]
    })
    const rows = db.plan_models.filter(p => p.plan_id === 'ok-go')
    expect(rows).toHaveLength(2)
    // A cost computed from missing rates would corrupt the log-scale dot chart
    // — estimates stay null while the credit row survives.
    expect(rows.find(row => row.model_id === 'openkodo/unrated-model')?.estimates).toBeNull()
    // The rated model estimates normally; the legacy five_hour_requests field
    // (null here, 900 there) never reaches the estimates either way.
    expect(rows.find(row => row.model_id === 'openkodo/glm-5-3-flash')?.estimates)
      .toEqual({ per_5h: 5617, per_week: 11235, per_month: 22471 })
    // The note carries the plan's window caps straight from plans.ts, so it
    // cannot drift when the plan's windows change.
    expect(rows.find(row => row.model_id === 'openkodo/glm-5-3-flash')?.note)
      .toContain('over the plan window caps ($25/5h · $50/7d · $100/mo)')
  })

  it('publishes no estimates when the rates price a request above the 5h cap', () => {
    const db = buildDatabase({
      ...baseInput,
      goatModels: [makeModel(), cmdFlash],
      openkodoLimits: [{ planCode: 'go', code: 'costly-model', monthlyLimitUsd: 100, fiveHourRequests: 0 }],
      // Cost = 10K·$2,500 + 90K·$100 + 500·$3,000 = 35,500,000μ$ — above the
      // $25 5h cap (25,000,000μ$), so per_5h would floor to 0.
      openkodoCatalog: [
        { ...okCatalog[0]!, code: 'costly-model', name: 'Costly', input: 2500, output: 3000, cacheRead: 100 }
      ]
    })
    const row = db.plan_models.find(p => p.plan_id === 'ok-go' && p.model_id === 'openkodo/costly-model')
    // A 0 estimate would send the dot chart's log-scale tick loop
    // (`for (let t = lo; t <= hi;)` over scaleLog values) into an infinite
    // spin — the credit row survives, the estimates do not.
    expect(row?.estimates).toBeNull()
    expect(row?.monthly_credits_usd).toBe(100)
  })

  it('pushes one pricing pair per resolved model id even when two codes join it', () => {
    const db = buildDatabase({
      ...baseInput,
      goatModels: [makeModel(), cmdFlash],
      openkodoLimits: [
        // Both codes alias onto deepseek/deepseek-v4.1-flash.
        { planCode: 'go', code: 'deepseek-v4.1-flash-1017', monthlyLimitUsd: 100, fiveHourRequests: 56400 },
        { planCode: 'go', code: 'deepseek-v4.1-flash-1017', monthlyLimitUsd: 100, fiveHourRequests: 56400 }
      ],
      openkodoCatalog: okCatalog
    })
    const tiers = db.pricing.filter(row => row.provider_id === 'openkodo').map(row => row.tier)
    expect(tiers).toEqual(['standard', 'off_peak'])
  })

  it('inherits the standard cache-read rate when the off-peak one is missing', () => {
    const db = buildDatabase({
      ...baseInput,
      goatModels: [makeModel(), cmdFlash],
      openkodoLimits: [{ planCode: 'go', code: 'deepseek-v4.1-flash-1017', monthlyLimitUsd: 100, fiveHourRequests: 56400 }],
      openkodoCatalog: [{ ...okCatalog[1]!, offPeakCacheRead: null }]
    })
    const offPeak = db.pricing.find(row => row.provider_id === 'openkodo' && row.tier === 'off_peak')
    // Falling back to 0 would advertise free cache reads off-peak.
    expect(offPeak?.cache_read).toBe(0.006)
  })
})
