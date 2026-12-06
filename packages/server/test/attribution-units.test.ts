import { describe, expect, it } from 'vitest'
import { extractAttribution, parseAttribution } from '../src/intake/attribution.ts'

describe('extractAttribution (ADR-0018)', () => {
  it('keeps the fixed keys, cleaned', () => {
    expect(
      extractAttribution({
        utm_source: ' facebook ',
        utm_medium: 'paid_social',
        utm_campaign: 'Winter drivers',
        utm_term: 'cdl jobs',
        utm_content: 'ad-3',
        _referrer: 'https://www.Search.example.com/results?q=dana%40example.com',
        _landing_page: 'https://careers.example.com/apply/?utm_source=facebook#top',
        fbclid: 'IwAR0abc-_x',
        gclid: 'Cj0KCQ.abc~1',
        gbraid: 'g1',
        wbraid: 'w1',
        ttclid: 't1',
        li_fat_id: 'l1',
        name_on_form: 'ignored',
      }),
    ).toEqual({
      utmSource: 'facebook',
      utmMedium: 'paid_social',
      utmCampaign: 'Winter drivers',
      utmTerm: 'cdl jobs',
      utmContent: 'ad-3',
      referrerHost: 'www.search.example.com',
      landingPath: '/apply/',
      fbclid: 'IwAR0abc-_x',
      gclid: 'Cj0KCQ.abc~1',
      gbraid: 'g1',
      wbraid: 'w1',
      ttclid: 't1',
      liFatId: 'l1',
    })
  })

  it('takes a bare host and a bare path', () => {
    expect(extractAttribution({ _referrer: 'jobs.example.com', _landing_page: '/apply?x=1' })).toEqual({
      referrerHost: 'jobs.example.com',
      landingPath: '/apply',
    })
  })

  it('drops what does not fit and keeps the rest', () => {
    expect(
      extractAttribution({
        utm_source: 'x'.repeat(201),
        utm_medium: 42,
        utm_campaign: ['', ' spring '],
        utm_term: 'line\nbreak',
        utm_content: '   ',
        _referrer: 'javascript://alert(1)',
        _landing_page: '//evil.example.com/x',
        fbclid: 'has space',
        gclid: 'y'.repeat(501),
        ttclid: { nested: true },
      }),
    ).toEqual({ utmCampaign: 'spring' })
    expect(extractAttribution({ _referrer: 'not a host!', _landing_page: 'relative/path' })).toEqual({})
  })

  it('reads only own known string keys back', () => {
    expect(parseAttribution('{"utmSource":"a","fbclid":7,"other":"x"}')).toEqual({ utmSource: 'a' })
    expect(parseAttribution('nope')).toEqual({})
    expect(parseAttribution('[]')).toEqual({})
  })
})
