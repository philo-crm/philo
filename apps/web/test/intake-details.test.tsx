import { fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { FunnelSettings } from '../src/FunnelSettings.tsx'
import { attributionScript, sampleForm } from '../src/IntakeDetails.tsx'
import { installFakeApi, TEST_FUNNELS } from './support/fake-api.ts'

const URL_OF_DEFAULT = TEST_FUNNELS[0]!.forms[0]!.intakeUrl

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('intake details', () => {
  it('shows each funnel its own URL, and copies it', async () => {
    const writeText = vi.fn(async () => undefined)
    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } })
    installFakeApi()
    render(<FunnelSettings section="form" onSessionExpired={vi.fn()} />)

    const panel = await screen.findByRole('region', { name: 'Website form' })
    expect(within(panel).getByText(URL_OF_DEFAULT)).toBeDefined()
    fireEvent.click(within(panel).getByRole('button', { name: /intake URL/ }))

    expect(writeText).toHaveBeenCalledWith(URL_OF_DEFAULT)
    expect(await within(panel).findByText('Copied')).toBeDefined()
  })

  it('offers a sample form that posts to the funnel and carries the spam trap', () => {
    const sample = sampleForm('https://philo.example.com/api/intake/abc')
    expect(sample).toContain('action="https://philo.example.com/api/intake/abc"')
    expect(sample).toContain('name="_hp"')
    expect(sample).toContain('name="email"')
  })
})

function setReferrer(value: string): void {
  Object.defineProperty(document, 'referrer', { value, configurable: true })
}

function form(action: string, inner = ''): HTMLFormElement {
  const element = document.createElement('form')
  element.setAttribute('action', action)
  element.innerHTML = inner
  document.body.appendChild(element)
  return element
}

function values(element: HTMLFormElement): Record<string, string> {
  return Object.fromEntries(Array.from(element.querySelectorAll('input')).map((input) => [input.name, input.value]))
}

describe('attribution script (ADR-0018)', () => {
  const INTAKE = 'https://philo.example.com/api/intake/abc'

  /** Runs the snippet's body as a page would, on the page as it stands. */
  function run(): void {
    // Sliced, not pattern-matched: the snippet is exactly one script element.
    const snippet = attributionScript(INTAKE)
    const open = '<script>'
    const close = '</script>'
    expect(snippet.startsWith(open) && snippet.endsWith(close)).toBe(true)
    new Function(snippet.slice(open.length, -close.length))()
  }

  afterEach(() => {
    sessionStorage.clear()
    document.body.innerHTML = ''
    setReferrer('')
    window.history.replaceState(null, '', '/')
  })

  it('fills forms that post to this Philo with the first touch, and leaves other forms alone', () => {
    window.history.replaceState(null, '', '/jobs/drivers?utm_source=facebook&utm_campaign=winter&fbclid=IwAR0&q=private')
    setReferrer('https://m.social.example.com/some/path?user=dana')
    const philo = form(INTAKE, '<input name="utm_source" value="set-by-site"><input name="email">')
    const other = form('https://elsewhere.example.com/subscribe')
    run()

    expect(values(philo)).toEqual({
      utm_source: 'set-by-site',
      email: '',
      utm_campaign: 'winter',
      fbclid: 'IwAR0',
      _referrer: 'm.social.example.com',
      _landing_page: '/jobs/drivers',
    })
    expect(values(other)).toEqual({})
    expect(JSON.stringify(values(philo))).not.toContain('private')
  })

  it('keeps the first touch across later pages of the visit', () => {
    window.history.replaceState(null, '', '/?utm_source=google')
    run()
    document.body.innerHTML = ''
    window.history.replaceState(null, '', '/apply?utm_source=newsletter')
    setReferrer(`${window.location.origin}/`)
    const philo = form(INTAKE)
    run()
    expect(values(philo)).toMatchObject({ utm_source: 'google', _landing_page: '/' })
  })

  it('records a referring site with no tags, but not a direct visit or the site itself', () => {
    window.history.replaceState(null, '', '/apply')
    setReferrer(`${window.location.origin}/home`)
    const first = form(INTAKE)
    run()
    expect(values(first)).toEqual({})

    document.body.innerHTML = ''
    setReferrer('https://jobs.example.com/listing/1')
    const second = form(INTAKE)
    run()
    expect(values(second)).toEqual({ _referrer: 'jobs.example.com', _landing_page: '/apply' })
  })

  it('fills a form added after load when it is submitted', () => {
    window.history.replaceState(null, '', '/?gclid=Cj0')
    run()
    const late = form(INTAKE)
    late.addEventListener('submit', (event) => event.preventDefault())
    late.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    expect(values(late)).toMatchObject({ gclid: 'Cj0' })
  })
})
