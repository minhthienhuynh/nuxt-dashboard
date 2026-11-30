import { describe, expect, it } from 'vitest'
import { openkodoRequestCostMicros, openkodoVendor, parseOpenkodoPlans } from './openkodo'

// Trimmed copy of https://openkodo.dev/api/public/plans: plan definitions
// carry micro-dollar money fields, `model_limits_detail` maps plan code →
// per-model { monthly_limit_micros, five_hour_requests }, and `models` is the
// same catalog the /api/public/models endpoint serves.
const plansJson = JSON.stringify({
  invite_enabled: true,
  plans: [
    {
      id: 'c3f19707',
      code: 'go',
      name: 'Go',
      price_cents: 990,
      // annual_price_cents / marketing_value_cents are pre-paid cycle and
      // promo-shaped amounts — intentionally not stored (same rule as od-go).
      annual_price_cents: 9900,
      currency: 'USD',
      included_credits_micros: 100000000,
      marketing_value_cents: 10000,
      max_api_keys: 3,
      max_concurrency: 20,
      requests_per_5h: 70000,
      credits_per_5h_micros: 25000000,
      credits_per_week_micros: 50000000,
      is_active: true
    },
    {
      id: '027c7178',
      code: 'pro',
      name: 'Pro',
      price_cents: 1990,
      included_credits_micros: 200000000,
      credits_per_5h_micros: 50000000,
      credits_per_week_micros: 100000000,
      is_active: true
    }
  ],
  model_limits: {
    go: { 'deepseek-v4.1-flash-1017': 100000000, 'glm-5.3-flash': 66000000 }
  },
  model_limits_detail: {
    go: {
      'deepseek-v4.1-flash-1017': { monthly_limit_micros: 100000000, five_hour_requests: 56400 },
      'glm-5.3-flash': { monthly_limit_micros: 66000000, five_hour_requests: 7700 }
    },
    pro: {
      'deepseek-v4.1-flash-1017': { monthly_limit_micros: 200000000, five_hour_requests: 112800 }
    }
  },
  models: [
    {
      id: '3adedfc5',
      code: 'deepseek-v4.1-flash-1017',
      kind: 'chat',
      name: 'DeepSeek V4.1 Flash 1017',
      provider: 'deepseek',
      upstream_model: 'deepseek-v4.1-flash-1017',
      family: 'DeepSeek',
      context_window: 1000000,
      max_output: 65536,
      input_price_micros_per_mtok: 300000,
      output_price_micros_per_mtok: 1200000,
      cached_input_price_micros_per_mtok: 6000,
      cache_write_price_micros_per_mtok: 0,
      high_input_price_micros_per_mtok: 0,
      offpeak_input_price_micros_per_mtok: 150000,
      offpeak_output_price_micros_per_mtok: 600000,
      offpeak_cached_input_price_micros_per_mtok: 3000,
      capabilities: ['text', 'reasoning', 'vision', 'tools'],
      is_active: true
    },
    {
      id: 'b1',
      code: 'glm-5.3-flash',
      kind: 'chat',
      name: 'GLM-5.3 Flash',
      provider: 'glm',
      family: 'GLM',
      context_window: 1000000,
      max_output: 131072,
      input_price_micros_per_mtok: 150000,
      output_price_micros_per_mtok: 500000,
      cached_input_price_micros_per_mtok: 30000,
      cache_write_price_micros_per_mtok: 0,
      offpeak_input_price_micros_per_mtok: 0,
      offpeak_output_price_micros_per_mtok: 0,
      capabilities: ['text', 'tools'],
      is_active: true
    },
    {
      id: 'v1',
      code: 'seedance-3',
      kind: 'video',
      name: 'Seedance 3',
      provider: 'bytedance',
      context_window: null,
      input_price_micros_per_mtok: 0,
      output_price_micros_per_mtok: 0,
      per_second_micros: 5000000,
      capabilities: [],
      is_active: true
    }
  ]
})

describe('parseOpenkodoPlans', () => {
  const parsed = parseOpenkodoPlans(plansJson)

  it('reads the plan definitions with micro-dollar money converted to dollars', () => {
    expect(parsed.planMeta).toHaveLength(2)
    expect(parsed.planMeta[0]).toEqual({
      code: 'go',
      name: 'Go',
      monthlyPriceUsd: 9.9,
      poolUsd: 100,
      fiveHourCapUsd: 25,
      weeklyCapUsd: 50
    })
  })

  it('reads the per-model limits of every plan, caps converted to dollars', () => {
    expect(parsed.limits).toHaveLength(3)
    const goFlash = parsed.limits.find(row => row.planCode === 'go' && row.code === 'deepseek-v4.1-flash-1017')
    expect(goFlash).toEqual({ planCode: 'go', code: 'deepseek-v4.1-flash-1017', monthlyLimitUsd: 100, fiveHourRequests: 56400 })
    const proFlash = parsed.limits.find(row => row.planCode === 'pro')
    expect(proFlash?.monthlyLimitUsd).toBe(200)
    expect(parsed.limits.find(row => row.code === 'glm-5.3-flash')?.monthlyLimitUsd).toBe(66)
  })

  it('reads catalog rates in dollars per 1M tokens, vendor mapped from the provider slug', () => {
    const flash = parsed.catalog.find(model => model.code === 'deepseek-v4.1-flash-1017')!
    expect(flash).toMatchObject({
      name: 'DeepSeek V4.1 Flash 1017',
      vendor: 'DeepSeek',
      contextWindow: 1000000,
      input: 0.3,
      output: 1.2,
      cacheRead: 0.006,
      offPeakInput: 0.15,
      offPeakOutput: 0.6,
      vision: true,
      reasoning: true,
      isActive: true
    })
    // glm → 'Z.ai', the label the other crawlers use for Zhipu models.
    expect(parsed.catalog.find(model => model.code === 'glm-5.3-flash')?.vendor).toBe('Z.ai')
    // A non-chat model parses too; membership comes from the plan's limits map,
    // which only lists chat models, so it never reaches the dataset.
    expect(parsed.catalog.find(model => model.code === 'seedance-3')).toMatchObject({ name: 'Seedance 3', vendor: 'ByteDance' })
  })

  it('returns empty structures for a missing or unparseable payload', () => {
    expect(parseOpenkodoPlans('')).toEqual({ catalog: [], limits: [], planMeta: [] })
    expect(parseOpenkodoPlans('<html>gateway error</html>')).toEqual({ catalog: [], limits: [], planMeta: [] })
    expect(parseOpenkodoPlans('{"plans": "not-an-array"}')).toEqual({ catalog: [], limits: [], planMeta: [] })
  })

  it('carries the catalog is_active flag, defaulting to active when absent', () => {
    const payload = JSON.stringify({
      models: [
        { code: 'active-model', name: 'Active', provider: 'deepseek', is_active: true, input_price_micros_per_mtok: 300000 },
        { code: 'retired-model', name: 'Retired', provider: 'deepseek', is_active: false, input_price_micros_per_mtok: 300000 },
        { code: 'unflagged-model', name: 'Unflagged', provider: 'deepseek', input_price_micros_per_mtok: 300000 }
      ]
    })
    const catalog = parseOpenkodoPlans(payload).catalog
    expect(catalog.map(model => [model.code, model.isActive])).toEqual([
      ['active-model', true],
      ['retired-model', false],
      ['unflagged-model', true]
    ])
  })

  it('drops limit rows without a positive monthly cap', () => {
    const weird = JSON.stringify({
      model_limits_detail: { go: { 'no-cap': { five_hour_requests: 10 }, 'zero-cap': { monthly_limit_micros: 0 } } }
    })
    expect(parseOpenkodoPlans(weird).limits).toEqual([])
  })
})

describe('openkodo constants', () => {
  it('maps provider slugs to the vendor labels the catalog uses', () => {
    expect(openkodoVendor('glm')).toBe('Z.ai')
    expect(openkodoVendor('kimi')).toBe('Moonshot AI')
    expect(openkodoVendor('qwen')).toBe('Alibaba')
    expect(openkodoVendor('deepseek')).toBe('DeepSeek')
    expect(openkodoVendor('unknown-lab')).toBe('unknown-lab')
    expect(openkodoVendor(null)).toBeNull()
  })
})

describe('openkodoRequestCostMicros', () => {
  // The pricing page's calculator shape (verified 2026-11-30): 100K input,
  // 90% cache reads, 500 output — deepseek flash off-peak → 2,070μ$ exactly
  // as the page's own 12,077-requests-per-5h row implies (25M ÷ 2,070).
  it('prices one calculator request off-peak when the model has off-peak rates', () => {
    const parsed = parseOpenkodoPlans(plansJson)
    const flash = parsed.catalog.find(model => model.code === 'deepseek-v4.1-flash-1017')!
    expect(openkodoRequestCostMicros(flash)).toBe(2_070)
  })

  // The widget's code falls back `offpeak_* || standard` per rate even though
  // its label claims the "standard rate" — zero off-peak figures must mean
  // standard pricing, never free tokens.
  it('falls back to the standard rate when off-peak is absent or zero', () => {
    const parsed = parseOpenkodoPlans(plansJson)
    const glm = parsed.catalog.find(model => model.code === 'glm-5.3-flash')!
    // 10K·$0.15 + 90K·$0.03 + 500·$0.5 = 4,450μ$.
    expect(openkodoRequestCostMicros(glm)).toBe(4_450)
  })

  it('returns null when a needed rate is unpublished on both tiers', () => {
    const parsed = parseOpenkodoPlans(plansJson)
    const flash = parsed.catalog.find(model => model.code === 'deepseek-v4.1-flash-1017')!
    // The off-peak rate alone is enough — only when BOTH tiers miss a rate is
    // the cost unknowable.
    expect(openkodoRequestCostMicros({ ...flash, output: null })).toBe(2_070)
    expect(openkodoRequestCostMicros({ ...flash, input: null, offPeakInput: null })).toBeNull()
    expect(openkodoRequestCostMicros({ ...flash, output: null, offPeakOutput: null })).toBeNull()
    expect(openkodoRequestCostMicros({ ...flash, cacheRead: null, offPeakCacheRead: null })).toBeNull()
  })

  // The vendor widget falls back PER RATE, not per tier: one off-peak rate
  // present while another is 0/absent mixes tiers within one request cost.
  it('mixes tiers per rate when off-peak covers only some of them', () => {
    const parsed = parseOpenkodoPlans(plansJson)
    const flash = parsed.catalog.find(model => model.code === 'deepseek-v4.1-flash-1017')!
    // Off-peak input ($0.15) + STANDARD cache read ($0.006) + off-peak output
    // ($0.6): 10K·0.15 + 90K·0.006 + 500·0.6 = 2,340μ$ — neither pure tier.
    expect(openkodoRequestCostMicros({ ...flash, offPeakCacheRead: 0 })).toBe(2_340)
    // And a zero standard rate under a missing off-peak one is genuinely free,
    // not a missing rate: 10K·0.15 + 90K·0 + 500·0.6 = 1,800μ$.
    expect(openkodoRequestCostMicros({ ...flash, offPeakCacheRead: null, cacheRead: 0 })).toBe(1_800)
  })
})
